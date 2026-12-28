/**
 * Automatic face obscuring. It runs entirely on this device: enabling it never uploads a frame.
 *
 * Every clip is handled in two steps:
 *
 * 1. **Find** the faces before the clip is encoded. The clip is decoded once at a small size, a
 *    neural face detector ({@link FaceDetector}) looks at several frames per second - and at the
 *    frames in between wherever a face moves, appears or disappears - and the detections are
 *    linked into tracks. Knowing the whole clip in advance is what makes it possible to cover a
 *    face from just before it is first recognised, and right through a moment in which it is not.
 * 2. **Obscure** each tracked face while the clip is drawn, by resampling it from the source frame
 *    through a tiny buffer. Downscaling destroys the detail irreversibly; scaling back up smoothly
 *    reads as a blur, and scaling back up without smoothing reads as a pixelation.
 */
import { CanvasSink } from 'mediabunny';
import type { InputVideoTrack, VideoSample } from 'mediabunny';
import type { FaceDetector } from './face-detector';
import { facesAt, facesChanged, linkFaces, type FaceBox, type FaceKeyframe, type FaceTrack } from './face-track';
import type { FaceBlurSetting } from '../types';

/** Seconds between two frames the detector looks at. */
const SAMPLE_SECONDS = 0.25;

/** The same while faces are in the picture and all of them stay where they are. */
const STEADY_SAMPLE_SECONDS = 0.5;

/** Where faces move or change, frames are examined until they are at most this far apart. */
const CLOSE_SAMPLE_SECONDS = 0.1;

/** Edge of the buffer a face is first reduced to, so its final few cells are true averages. */
const REDUCED_EDGE = 64;

export const FACE_BLUR_LABELS: Record<FaceBlurSetting, string> = {
	off: 'off',
	blur: 'blurred faces',
	strong: 'strongly blurred faces',
	pixelate: 'pixelated faces',
};

interface FaceBlurPreset {
	/** How far a detected box grows on each side, as a fraction of its size. */
	padding: number;
	/** Picture cells left across a face, however large it is on screen. Fewer destroy more detail. */
	cells: number;
	/** Hard blocks instead of a smooth blur. */
	pixelate: boolean;
}

const PRESETS: Record<Exclude<FaceBlurSetting, 'off'>, FaceBlurPreset> = {
	blur: { padding: 0.22, cells: 6, pixelate: false },
	strong: { padding: 0.35, cells: 4, pixelate: false },
	pixelate: { padding: 0.2, cells: 8, pixelate: true },
};

const isFaceBlurEnabled = (setting: FaceBlurSetting): setting is Exclude<FaceBlurSetting, 'off'> =>
	setting !== 'off';

export const faceBlurPreset = (setting: FaceBlurSetting): FaceBlurPreset | null =>
	isFaceBlurEnabled(setting) ? PRESETS[setting] : null;

/** The faces of one clip, over the time range that was analysed. */
export interface FacePlan {
	tracks: FaceTrack[];
	/** Frames the detector looked at. */
	examinedFrames: number;
}

interface SmallFrame {
	time: number;
	canvas: OffscreenCanvas;
}

/** Decodes `from`..`to` (source seconds) at a small size and follows every face in it. */
export async function analyzeClipFaces(
	videoTrack: InputVideoTrack,
	from: number,
	to: number,
	detector: FaceDetector,
	isCanceled: () => boolean,
): Promise<FacePlan | null> {
	const displayWidth = await videoTrack.getDisplayWidth();
	const displayHeight = await videoTrack.getDisplayHeight();
	const scale = Math.min(1, detector.longEdge / Math.max(1, displayWidth, displayHeight));
	// Only one side is fixed: the sink derives the other, so the picture is never distorted.
	const sink = new CanvasSink(
		videoTrack,
		displayWidth >= displayHeight
			? { width: Math.max(16, Math.round(displayWidth * scale)) }
			: { height: Math.max(16, Math.round(displayHeight * scale)) },
	);

	const keyframes: FaceKeyframe[] = [];
	const examine = async ({ time, canvas }: SmallFrame): Promise<FaceKeyframe> => {
		const keyframe = { time, faces: await detector.detect(canvas) };
		keyframes.push(keyframe);
		return keyframe;
	};

	/** Examines frames between two samples for as long as the faces differ from one to the other. */
	const refine = async (before: FaceKeyframe, frames: SmallFrame[], after: FaceKeyframe): Promise<void> => {
		if (frames.length === 0 || isCanceled()) return;
		if (after.time - before.time <= CLOSE_SAMPLE_SECONDS || !facesChanged(before.faces, after.faces)) return;
		const middle = frames.length >> 1;
		const found = await examine(frames[middle]);
		await refine(before, frames.slice(0, middle), found);
		await refine(found, frames.slice(middle + 1), after);
	};

	let previous: FaceKeyframe | null = null;
	let waiting: SmallFrame[] = [];
	let interval = SAMPLE_SECONDS;
	const examineWaiting = async () => {
		const newest = waiting.pop();
		if (!newest) return;
		const current = await examine(newest);
		if (previous) await refine(previous, waiting, current);
		const steady = current.faces.length > 0 && previous !== null && !facesChanged(previous.faces, current.faces);
		interval = steady ? STEADY_SAMPLE_SECONDS : SAMPLE_SECONDS;
		previous = current;
		waiting = [];
	};

	for await (const { canvas, timestamp } of sink.canvases(from, to)) {
		if (isCanceled()) return null;
		if (!(canvas instanceof OffscreenCanvas)) throw new Error('frames cannot be read in this context');
		waiting.push({ time: timestamp, canvas });
		const last = previous as FaceKeyframe | null;
		if (!last || timestamp - last.time >= interval - 1e-3) await examineWaiting();
	}
	await examineWaiting();
	if (isCanceled()) return null;

	keyframes.sort((a, b) => a.time - b.time);
	return { tracks: linkFaces(keyframes), examinedFrames: keyframes.length };
}

const createBuffer = (): OffscreenCanvasRenderingContext2D => {
	const context = new OffscreenCanvas(REDUCED_EDGE, REDUCED_EDGE).getContext('2d', { alpha: false });
	if (!context) throw new Error('Could not create the face blur context.');
	context.imageSmoothingEnabled = true;
	context.imageSmoothingQuality = 'high';
	return context;
};

/** Hides the tracked faces of a single clip while its frames are drawn. */
export class FaceBlurrer {
	private readonly reduced = createBuffer();
	private readonly cells = createBuffer();

	constructor(
		private readonly preset: FaceBlurPreset,
		private readonly plan: FacePlan,
	) {}

	/**
	 * Covers the faces of `sample`, which was just drawn into a `width`x`height` area of `ctx` with
	 * `fit`. Must run under the same canvas transform as the sample itself, so that the covers
	 * follow the stabilizer and every transition exactly.
	 */
	draw(
		ctx: OffscreenCanvasRenderingContext2D,
		sample: VideoSample,
		width: number,
		height: number,
		fit: 'contain' | 'cover' | 'fill',
	): void {
		const faces = facesAt(this.plan.tracks, sample.timestamp);
		if (faces.length === 0) return;
		const sourceWidth = sample.displayWidth;
		const sourceHeight = sample.displayHeight;
		const scales = [width / sourceWidth, height / sourceHeight];
		const uniform = fit === 'contain' ? Math.min(...scales) : Math.max(...scales);
		const [scaleX, scaleY] = fit === 'fill' ? scales : [uniform, uniform];
		const left = (width - sourceWidth * scaleX) / 2;
		const top = (height - sourceHeight * scaleY) / 2;
		for (const face of faces) {
			this.cover(ctx, sample, face, (x, y, w, h) => [left + x * scaleX, top + y * scaleY, w * scaleX, h * scaleY]);
		}
	}

	private cover(
		ctx: OffscreenCanvasRenderingContext2D,
		sample: VideoSample,
		face: FaceBox,
		place: (x: number, y: number, width: number, height: number) => [number, number, number, number],
	): void {
		const { padding, cells, pixelate } = this.preset;
		const sourceWidth = sample.displayWidth;
		const sourceHeight = sample.displayHeight;
		const fullLeft = (face.x - face.width * padding) * sourceWidth;
		const fullTop = (face.y - face.height * padding) * sourceHeight;
		const fullWidth = face.width * (1 + padding * 2) * sourceWidth;
		const fullHeight = face.height * (1 + padding * 2) * sourceHeight;
		const x = Math.max(0, Math.floor(fullLeft));
		const y = Math.max(0, Math.floor(fullTop));
		const width = Math.min(sourceWidth, Math.ceil(fullLeft + fullWidth)) - x;
		const height = Math.min(sourceHeight, Math.ceil(fullTop + fullHeight)) - y;
		if (width < 2 || height < 2) return;

		const across = Math.max(1, Math.round((cells * width) / fullWidth));
		const down = Math.max(1, Math.min(REDUCED_EDGE, Math.round((cells * height) / fullWidth)));
		sample.draw(this.reduced, x, y, width, height, 0, 0, REDUCED_EDGE, REDUCED_EDGE);
		this.cells.drawImage(this.reduced.canvas, 0, 0, REDUCED_EDGE, REDUCED_EDGE, 0, 0, across, down);

		ctx.save();
		if (!pixelate) {
			// An ellipse follows a head far better than a rectangle, so the covered area does not
			// announce itself as a pasted-on box. It is that of the whole head even at a frame edge.
			const [ellipseX, ellipseY, ellipseWidth, ellipseHeight] = place(fullLeft, fullTop, fullWidth, fullHeight);
			ctx.beginPath();
			ctx.ellipse(
				ellipseX + ellipseWidth / 2,
				ellipseY + ellipseHeight / 2,
				ellipseWidth / 2,
				ellipseHeight / 2,
				0,
				0,
				Math.PI * 2,
			);
			ctx.clip();
		}
		ctx.imageSmoothingEnabled = !pixelate;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(this.cells.canvas, 0, 0, across, down, ...place(x, y, width, height));
		ctx.restore();
	}
}
