/**
 * Face detection with RetinaFace (ResNet-50), run on this device by ONNX Runtime Web - on the GPU
 * through WebGPU where the browser has it, otherwise on the CPU through WebAssembly.
 *
 * The model and the runtime are large, so both are only fetched once face privacy is used. After
 * that the service worker keeps them, and detection works offline like everything else.
 */
import type { InferenceSession, Tensor } from 'onnxruntime-web/webgpu';
import runtimeWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import fullGraphUrl from '../assets/retinaface-resnet50-full.onnx?url';
import halfGraphUrl from '../assets/retinaface-resnet50-half.onnx?url';
import weightsUrl from '../assets/retinaface-resnet50.bin?url';
import { suppressOverlaps, type FaceBox } from './face-track';

/** Largest picture the detector ever looks at, as the length of its long edge. */
const MAX_DETECTION_EDGE = 1280;

/**
 * Long edge of the picture that is examined. A larger one finds smaller and more distant faces, and
 * takes longer in proportion to its area; close faces are found equally well at all of them.
 */
const DETECTION_EDGES = { fast: MAX_DETECTION_EDGE, normal: 960, slow: 640 };

/** A GPU that examines a warm-up picture within this time has room for the largest size. */
const FAST_RUN_MS = 150;

/** Name under which both graphs refer to the weight file they share. */
const WEIGHTS_NAME = 'retinaface-resnet50.bin';

/** Weakest detection reported; the tracker decides which of the weak ones to believe. */
const MIN_SCORE = 0.3;

/** The network halves its input five times, so both sides have to be a multiple of this. */
const INPUT_MULTIPLE = 32;

/** Anchor sizes per output stride, and the scaling of the predicted offsets, as trained. */
const LEVELS = [
	{ stride: 8, sizes: [16, 32] },
	{ stride: 16, sizes: [64, 128] },
	{ stride: 32, sizes: [256, 512] },
];
const CENTER_VARIANCE = 0.1;
const SIZE_VARIANCE = 0.2;

/** Mean colour of the training data (red, green, blue), subtracted from every pixel. */
const MEAN_COLOR = [123, 117, 104];

type Runtime = typeof import('onnxruntime-web/webgpu');

/** Files that have to be available for face privacy to work offline. */
export const FACE_DETECTOR_FILES = [weightsUrl, halfGraphUrl, fullGraphUrl, runtimeWasmUrl];

/** Turns the raw network output for a `width`x`height` input into boxes, in input pixels. */
export const decodeFaces = (
	scores: ArrayLike<number>,
	offsets: ArrayLike<number>,
	width: number,
	height: number,
	minScore = MIN_SCORE,
): FaceBox[] => {
	const boxes: FaceBox[] = [];
	let anchor = 0;
	for (const { stride, sizes } of LEVELS) {
		const rows = Math.ceil(height / stride);
		const columns = Math.ceil(width / stride);
		for (let row = 0; row < rows; row++) {
			for (let column = 0; column < columns; column++) {
				for (const size of sizes) {
					const score = scores[anchor];
					if (score >= minScore) {
						const at = anchor * 4;
						const centerX = (column + 0.5) * stride + offsets[at] * CENTER_VARIANCE * size;
						const centerY = (row + 0.5) * stride + offsets[at + 1] * CENTER_VARIANCE * size;
						const boxWidth = size * Math.exp(offsets[at + 2] * SIZE_VARIANCE);
						const boxHeight = size * Math.exp(offsets[at + 3] * SIZE_VARIANCE);
						boxes.push({
							x: centerX - boxWidth / 2,
							y: centerY - boxHeight / 2,
							width: boxWidth,
							height: boxHeight,
							score,
						});
					}
					anchor++;
				}
			}
		}
	}
	return suppressOverlaps(boxes);
};

export class FaceDetector {
	private canvas = new OffscreenCanvas(INPUT_MULTIPLE, INPUT_MULTIPLE);
	private input = new Float32Array(0);
	/** A session runs one picture at a time, while several clips are analysed side by side. */
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly runtime: Runtime,
		private readonly session: InferenceSession,
		readonly backend: 'GPU' | 'CPU',
		/** Long edge of the picture that is examined, in pixels. */
		public longEdge: number,
	) {}

	/** Finds the faces in `picture`; the boxes are fractions of its width and height. */
	detect(picture: OffscreenCanvas): Promise<FaceBox[]> {
		const result = this.queue.then(() => this.run(picture));
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async run(picture: OffscreenCanvas): Promise<FaceBox[]> {
		const pictureEdge = Math.max(picture.width, picture.height);
		// Enlarging a small picture any further would add work, but no detail to find faces in.
		const scale = Math.min(this.longEdge, Math.max(DETECTION_EDGES.slow, pictureEdge)) / pictureEdge;
		const drawnWidth = Math.max(1, Math.round(picture.width * scale));
		const drawnHeight = Math.max(1, Math.round(picture.height * scale));
		const width = Math.ceil(drawnWidth / INPUT_MULTIPLE) * INPUT_MULTIPLE;
		const height = Math.ceil(drawnHeight / INPUT_MULTIPLE) * INPUT_MULTIPLE;
		if (this.canvas.width !== width || this.canvas.height !== height) {
			this.canvas = new OffscreenCanvas(width, height);
			this.input = new Float32Array(width * height * 3);
		}
		const context = this.canvas.getContext('2d', { alpha: false, willReadFrequently: true });
		if (!context) throw new Error('Could not create the face detection context.');
		context.fillStyle = `rgb(${MEAN_COLOR.join(' ')})`;
		context.fillRect(0, 0, width, height);
		context.imageSmoothingQuality = 'high';
		context.drawImage(picture, 0, 0, drawnWidth, drawnHeight);

		// The network was trained on blue-green-red planes.
		const pixels = context.getImageData(0, 0, width, height).data;
		const plane = width * height;
		for (let index = 0, at = 0; index < plane; index++, at += 4) {
			this.input[index] = pixels[at + 2] - MEAN_COLOR[2];
			this.input[plane + index] = pixels[at + 1] - MEAN_COLOR[1];
			this.input[plane * 2 + index] = pixels[at] - MEAN_COLOR[0];
		}

		const image: Tensor = new this.runtime.Tensor('float32', this.input, [1, 3, height, width]);
		const output = await this.session.run({ image });
		const faces = decodeFaces(
			(await output.scores.getData()) as Float32Array,
			(await output.boxes.getData()) as Float32Array,
			width,
			height,
		);
		return faces.map((face) => ({
			x: face.x / drawnWidth,
			y: face.y / drawnHeight,
			width: face.width / drawnWidth,
			height: face.height / drawnHeight,
			score: face.score,
		}));
	}
}

const download = async (url: string): Promise<Uint8Array> => {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`the model could not be read (HTTP ${response.status})`);
	return new Uint8Array(await response.arrayBuffer());
};

interface GpuAdapter {
	features: { has(name: string): boolean };
}

const createDetector = async (): Promise<FaceDetector> => {
	const [runtime, weights] = await Promise.all([import('onnxruntime-web/webgpu'), download(weightsUrl)]);
	runtime.env.wasm.wasmPaths = { wasm: runtimeWasmUrl };
	runtime.env.logLevel = 'error';

	const open = async (provider: 'webgpu' | 'wasm', graphUrl: string, longEdge: number): Promise<FaceDetector> => {
		const session = await runtime.InferenceSession.create(await download(graphUrl), {
			executionProviders: [provider],
			graphOptimizationLevel: 'all',
			externalData: [{ path: WEIGHTS_NAME, data: weights }],
			logSeverityLevel: 3,
		});
		return new FaceDetector(runtime, session, provider === 'webgpu' ? 'GPU' : 'CPU', longEdge);
	};

	const gpu = (navigator as { gpu?: { requestAdapter(): Promise<GpuAdapter | null> } }).gpu;
	const adapter = await gpu?.requestAdapter().catch(() => null);
	if (adapter) {
		try {
			// Half precision is a good deal faster and finds the same faces, but not every GPU has it.
			const graph = adapter.features.has('shader-f16') ? halfGraphUrl : fullGraphUrl;
			const detector = await open('webgpu', graph, DETECTION_EDGES.normal);
			const picture = new OffscreenCanvas(960, 540);
			picture.getContext('2d');
			// The first run compiles the shaders and shows whether this GPU can run the model at all;
			// the second one shows how fast it is.
			await detector.detect(picture);
			const startedAt = performance.now();
			await detector.detect(picture);
			if (performance.now() - startedAt <= FAST_RUN_MS) detector.longEdge = DETECTION_EDGES.fast;
			return detector;
		} catch {
			/* Fall through to the CPU: slower, but it runs everywhere. */
		}
	}
	return open('wasm', fullGraphUrl, DETECTION_EDGES.slow);
};

let detectorPromise: Promise<FaceDetector> | null = null;

/** Loads the detector once per worker; every clip that is analysed shares it. */
export const loadFaceDetector = (): Promise<FaceDetector> => {
	detectorPromise ??= createDetector().catch((error: unknown) => {
		detectorPromise = null;
		throw error;
	});
	return detectorPromise;
};
