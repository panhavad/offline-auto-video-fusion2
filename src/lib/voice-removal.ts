/**
 * On-device voice removal: keeps a clip's background sound (wind, traffic, water, crowd) and takes
 * out the people talking close to the camera, so private conversations never end up in the output.
 *
 * It runs in two passes, like the stabilizer:
 *
 * 1. {@link VoiceAnalyzer} listens to the clip once. It learns the background's spectrum (a low
 *    percentile of every frequency bin over time) and finds the passages where speech rises above
 *    it - voiced speech is both louder than the background in the speech band and strongly
 *    periodic (vocal-cord pitch), which most background sound is not.
 * 2. {@link VoiceRemover} re-synthesises the audio with a short-time Fourier transform. Outside the
 *    speech passages the sound passes through untouched. Inside them, every speech-band bin that
 *    rises above the background is replaced by background-level noise with a random phase, so the
 *    words become unintelligible instead of merely quieter, while the room tone keeps going.
 *
 * Everything stays on this device; nothing is uploaded or recognised.
 */
import type { VoiceRemovalSetting } from '../types';
import { AUDIO_SAMPLE_RATE } from './audio';

const FRAME = 2048;
const HOP = FRAME / 4;
const BINS = FRAME / 2 + 1;
const HISTOGRAM_MIN_DB = -160;
const HISTOGRAM_MAX_DB = 80;
const HISTOGRAM_BUCKETS = HISTOGRAM_MAX_DB - HISTOGRAM_MIN_DB;
/** Speech band used for detection (formants carry most of the energy here). */
const DETECT_LOW_HZ = 250;
const DETECT_HIGH_HZ = 4000;
/** Band that is replaced while someone speaks: male pitch up to sibilants. */
const REMOVE_LOW_HZ = 60;
const REMOVE_HIGH_HZ = 11000;
/** Range of human voice pitch searched by the periodicity detector. */
const PITCH_LOW_HZ = 70;
const PITCH_HIGH_HZ = 400;
/** Fade between untouched and replaced audio at the edge of a speech passage. */
const MASK_RAMP_SECONDS = 0.06;
/** Comfort-noise level relative to the background's 25th percentile (about the RMS of a noise floor). */
const COMFORT_GAIN = 1.85;
/** The background level is followed over roughly this many seconds before each passage. */
const AMBIENT_SECONDS = 1.5;
const AMBIENT_ALPHA = HOP / (AUDIO_SAMPLE_RATE * AMBIENT_SECONDS);
/** A loud moment (a horn, a door) just before someone speaks must not set the fill level. */
const AMBIENT_CEILING = 6;

export const VOICE_REMOVAL_LABELS: Record<VoiceRemovalSetting, string> = {
	off: 'Keep all sound',
	auto: 'Voice removal',
	strict: 'Voice removal (strict)',
};

export interface VoiceRemovalPreset {
	/** Speech-band level above the background (dB) that counts as voiced speech... */
	snrVoiced: number;
	/** ...when its cepstral pitch peak stands this many deviations above the other quefrencies. */
	harmonicityVoiced: number;
	/** A louder frame needs less periodicity. */
	snrLoud: number;
	harmonicityLoud: number;
	/** Anything this far above the background is treated as speech whatever it sounds like. */
	snrAlways: number;
	/** Passages with less voiced sound than this are ignored (clicks, a single bird call). */
	minVoicedSeconds: number;
	/** Pauses shorter than this between words are bridged into one passage. */
	bridgeSeconds: number;
	/** Margin added before and after each passage, which also covers unvoiced consonants. */
	padBeforeSeconds: number;
	padAfterSeconds: number;
	/** Replace every speech-band bin inside a passage, not only the ones louder than the background. */
	replaceAll: boolean;
}

export const voiceRemovalPreset = (setting: VoiceRemovalSetting): VoiceRemovalPreset | null => {
	if (setting === 'auto') {
		return {
			snrVoiced: 8,
			harmonicityVoiced: 4,
			snrLoud: 16,
			harmonicityLoud: 3.5,
			snrAlways: Infinity,
			minVoicedSeconds: 0.15,
			bridgeSeconds: 0.4,
			padBeforeSeconds: 0.2,
			padAfterSeconds: 0.35,
			replaceAll: false,
		};
	}
	if (setting === 'strict') {
		return {
			snrVoiced: 5,
			harmonicityVoiced: 3.6,
			snrLoud: 11,
			harmonicityLoud: 3.3,
			snrAlways: 22,
			minVoicedSeconds: 0.08,
			bridgeSeconds: 0.7,
			padBeforeSeconds: 0.35,
			padAfterSeconds: 0.6,
			replaceAll: true,
		};
	}
	return null;
};

// ---------------------------------------------------------------------------
// FFT
// ---------------------------------------------------------------------------

/** In-place iterative radix-2 complex FFT for a fixed power-of-two size. */
class Fft {
	private readonly reverse: Uint32Array;
	private readonly cos: Float64Array;
	private readonly sin: Float64Array;

	constructor(readonly size: number) {
		const bits = Math.round(Math.log2(size));
		this.reverse = new Uint32Array(size);
		for (let index = 0; index < size; index++) {
			let reversed = 0;
			for (let bit = 0; bit < bits; bit++) reversed |= ((index >> bit) & 1) << (bits - 1 - bit);
			this.reverse[index] = reversed;
		}
		this.cos = new Float64Array(size / 2);
		this.sin = new Float64Array(size / 2);
		for (let index = 0; index < size / 2; index++) {
			this.cos[index] = Math.cos((2 * Math.PI * index) / size);
			this.sin[index] = Math.sin((2 * Math.PI * index) / size);
		}
	}

	transform(re: Float32Array, im: Float32Array, inverse = false): void {
		const n = this.size;
		const reverse = this.reverse;
		const cos = this.cos;
		const sin = this.sin;
		for (let index = 0; index < n; index++) {
			const swap = reverse[index];
			if (swap > index) {
				const r = re[index];
				re[index] = re[swap];
				re[swap] = r;
				const i = im[index];
				im[index] = im[swap];
				im[swap] = i;
			}
		}
		const sign = inverse ? 1 : -1;
		for (let length = 2; length <= n; length <<= 1) {
			const half = length >> 1;
			const step = (n / length) | 0;
			for (let k = 0; k < half; k++) {
				const wr = cos[k * step];
				const wi = sign * sin[k * step];
				for (let a = k; a < n; a += length) {
					const b = a + half;
					const br = re[b];
					const bi = im[b];
					const xr = br * wr - bi * wi;
					const xi = br * wi + bi * wr;
					const ar = re[a];
					const ai = im[a];
					re[b] = ar - xr;
					im[b] = ai - xi;
					re[a] = ar + xr;
					im[a] = ai + xi;
				}
			}
		}
		if (inverse) {
			const scale = 1 / n;
			for (let index = 0; index < n; index++) {
				re[index] *= scale;
				im[index] *= scale;
			}
		}
	}
}

/**
 * Square-root periodic Hann window: used for analysis *and* synthesis, the product is a Hann
 * window, which sums to exactly 2 at 75 % overlap - so untouched frames reconstruct perfectly.
 */
const SQRT_HANN = (() => {
	const window = new Float32Array(FRAME);
	for (let index = 0; index < FRAME; index++) {
		window[index] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * index) / FRAME));
	}
	return window;
})();
const OVERLAP_GAIN = 0.5;

const binOf = (hz: number) => Math.min(BINS - 1, Math.max(0, Math.round((hz * FRAME) / AUDIO_SAMPLE_RATE)));

/** Random unit phasors for the comfort noise; a table is far cheaper than cos/sin per bin. */
const PHASE_TABLE_SIZE = 8192;
const PHASE_COS = new Float32Array(PHASE_TABLE_SIZE);
const PHASE_SIN = new Float32Array(PHASE_TABLE_SIZE);
for (let index = 0; index < PHASE_TABLE_SIZE; index++) {
	const phase = (2 * Math.PI * index) / PHASE_TABLE_SIZE;
	PHASE_COS[index] = Math.cos(phase);
	PHASE_SIN[index] = Math.sin(phase);
}

/** Small, fast deterministic PRNG for the random phases (xorshift32). */
const createRandom = (seed: number) => {
	let state = seed >>> 0 || 0x9e3779b9;
	return () => {
		state ^= state << 13;
		state >>>= 0;
		state ^= state >>> 17;
		state ^= state << 5;
		state >>>= 0;
		return state / 0x100000000;
	};
};

// ---------------------------------------------------------------------------
// Pass 1: analysis
// ---------------------------------------------------------------------------

export interface VoicePassage {
	/** Seconds, on the clock that was passed to the analyzer. */
	start: number;
	end: number;
}

export interface VoicePlan {
	/** Passages to clean, sorted and non-overlapping. */
	passages: VoicePassage[];
	/** Comfort-noise magnitude per FFT bin: what the background sounds like. */
	floor: Float32Array;
	replaceAll: boolean;
}

/** Collects the per-frame statistics of a clip's audio (mono, 48 kHz). */
export class VoiceAnalyzer {
	private readonly fft = new Fft(FRAME);
	private readonly re = new Float32Array(FRAME);
	private readonly im = new Float32Array(FRAME);
	private readonly histogram = new Uint32Array(BINS * HISTOGRAM_BUCKETS);
	private readonly energies: number[] = [];
	private readonly harmonicities: number[] = [];
	private pending = new Float32Array(FRAME * 4);
	private pendingLength = 0;
	private origin: number | null = null;
	private readonly detectLow = binOf(DETECT_LOW_HZ);
	private readonly detectHigh = binOf(DETECT_HIGH_HZ);
	private readonly pitchBandLow = binOf(PITCH_LOW_HZ);
	private readonly logSpectrum = new Float32Array(BINS);
	private readonly pitchLowLag = Math.floor(AUDIO_SAMPLE_RATE / PITCH_HIGH_HZ);
	private readonly pitchHighLag = Math.ceil(AUDIO_SAMPLE_RATE / PITCH_LOW_HZ);

	/** Adds mono samples; `time` (seconds) of the first call becomes the analysis clock's origin. */
	push(samples: Float32Array, time: number): void {
		this.origin ??= time;
		if (this.pendingLength + samples.length > this.pending.length) {
			const grown = new Float32Array(Math.max(this.pending.length * 2, this.pendingLength + samples.length));
			grown.set(this.pending.subarray(0, this.pendingLength));
			this.pending = grown;
		}
		this.pending.set(samples, this.pendingLength);
		this.pendingLength += samples.length;

		let offset = 0;
		while (this.pendingLength - offset >= FRAME) {
			this.analyzeFrame(this.pending, offset);
			offset += HOP;
		}
		if (offset > 0) {
			this.pending.copyWithin(0, offset, this.pendingLength);
			this.pendingLength -= offset;
		}
	}

	private analyzeFrame(source: Float32Array, offset: number): void {
		const { re, im } = this;
		for (let index = 0; index < FRAME; index++) {
			re[index] = source[offset + index] * SQRT_HANN[index];
			im[index] = 0;
		}
		this.fft.transform(re, im);

		let energy = 0;
		let logSum = 0;
		const logs = this.logSpectrum;
		for (let bin = 0; bin < BINS; bin++) {
			const power = re[bin] * re[bin] + im[bin] * im[bin] + 1e-30;
			const db = 10 * Math.log10(power);
			const bucket = Math.min(HISTOGRAM_BUCKETS - 1, Math.max(0, Math.floor(db - HISTOGRAM_MIN_DB)));
			this.histogram[bin * HISTOGRAM_BUCKETS + bucket]++;
			if (bin >= this.detectLow && bin <= this.detectHigh) energy += power;
			logs[bin] = db;
			if (bin >= this.pitchBandLow && bin <= this.detectHigh) logSum += db;
		}

		// Cepstral peak: voiced speech is a comb of pitch harmonics, which shows up as one sharp
		// peak at the pitch period in the cepstrum. The spectral tilt of rumble, wind or traffic only
		// reaches the lowest quefrencies, so - unlike plain autocorrelation - it cannot fake a voice.
		const logMean = logSum / (this.detectHigh - this.pitchBandLow + 1);
		for (let bin = 0; bin < BINS; bin++) {
			re[bin] = bin >= this.pitchBandLow && bin <= this.detectHigh ? logs[bin] - logMean : 0;
			im[bin] = 0;
		}
		for (let bin = 1; bin < BINS - 1; bin++) {
			re[FRAME - bin] = re[bin];
			im[FRAME - bin] = 0;
		}
		this.fft.transform(re, im, true);

		let peak = -Infinity;
		let sum = 0;
		let sumSquares = 0;
		const count = this.pitchHighLag - this.pitchLowLag + 1;
		for (let lag = this.pitchLowLag; lag <= this.pitchHighLag; lag++) {
			const value = re[lag];
			if (value > peak) peak = value;
			sum += value;
			sumSquares += value * value;
		}
		const mean = sum / count;
		const deviation = Math.sqrt(Math.max(1e-20, sumSquares / count - mean * mean));
		this.energies.push(energy);
		this.harmonicities.push((peak - mean) / deviation);
	}

	/** Magnitude below which `fraction` of the frames of a bin stayed. */
	private percentileMagnitude(bin: number, fraction: number): number {
		const base = bin * HISTOGRAM_BUCKETS;
		let total = 0;
		for (let bucket = 0; bucket < HISTOGRAM_BUCKETS; bucket++) total += this.histogram[base + bucket];
		if (total === 0) return 0;
		const target = total * fraction;
		let seen = 0;
		for (let bucket = 0; bucket < HISTOGRAM_BUCKETS; bucket++) {
			seen += this.histogram[base + bucket];
			if (seen >= target) return 10 ** ((bucket + 0.5 + HISTOGRAM_MIN_DB) / 20);
		}
		return 10 ** (HISTOGRAM_MAX_DB / 20);
	}

	finish(preset: VoiceRemovalPreset): VoicePlan {
		const floor = new Float32Array(BINS);
		for (let bin = 0; bin < BINS; bin++) floor[bin] = this.percentileMagnitude(bin, 0.25) * COMFORT_GAIN;

		const origin = this.origin ?? 0;
		const frameCount = this.energies.length;
		const replaceAll = preset.replaceAll;
		if (frameCount === 0) return { passages: [], floor, replaceAll };

		// Digital silence (muted mic, padding) must not drag the background estimate to zero.
		const audible = this.energies.filter((energy) => energy > 1e-12).sort((a, b) => a - b);
		if (audible.length === 0) return { passages: [], floor, replaceAll };
		const noiseEnergy = Math.max(audible[Math.floor((audible.length - 1) * 0.1)], 1e-12);

		const hopSeconds = HOP / AUDIO_SAMPLE_RATE;
		const centerOf = (frame: number) => origin + (frame * HOP + FRAME / 2) / AUDIO_SAMPLE_RATE;

		const runs: { start: number; end: number; voiced: number }[] = [];
		for (let frame = 0; frame < frameCount; frame++) {
			const energy = this.energies[frame];
			if (energy <= 1e-12) continue;
			const snr = 10 * Math.log10(energy / noiseEnergy);
			const harmonicity = this.harmonicities[frame];
			const speech =
				(snr >= preset.snrVoiced && harmonicity >= preset.harmonicityVoiced) ||
				(snr >= preset.snrLoud && harmonicity >= preset.harmonicityLoud) ||
				snr >= preset.snrAlways;
			if (!speech) continue;
			const start = centerOf(frame) - hopSeconds / 2;
			const end = start + hopSeconds;
			const last = runs[runs.length - 1];
			if (last && start - last.end <= preset.bridgeSeconds) {
				last.end = end;
				last.voiced += hopSeconds;
			} else {
				runs.push({ start, end, voiced: hopSeconds });
			}
		}

		const passages: VoicePassage[] = [];
		for (const run of runs) {
			if (run.voiced < preset.minVoicedSeconds) continue;
			const start = run.start - preset.padBeforeSeconds;
			const end = run.end + preset.padAfterSeconds;
			const last = passages[passages.length - 1];
			if (last && start <= last.end) last.end = Math.max(last.end, end);
			else passages.push({ start, end });
		}
		return { passages, floor, replaceAll };
	}
}

/** Seconds of speech inside [from, to], plus the passages clipped to that range and made relative to `from`. */
export const summarizePassages = (
	passages: VoicePassage[],
	from: number,
	to: number,
): { seconds: number; passages: VoicePassage[] } => {
	const clipped: VoicePassage[] = [];
	let seconds = 0;
	for (const passage of passages) {
		const start = Math.max(from, passage.start);
		const end = Math.min(to, passage.end);
		if (end - start <= 0.01) continue;
		seconds += end - start;
		clipped.push({ start: start - from, end: end - from });
	}
	return { seconds, passages: clipped };
};

// ---------------------------------------------------------------------------
// Pass 2: removal
// ---------------------------------------------------------------------------

/**
 * Streaming STFT processor for planar audio. Output lags the input internally, so {@link process}
 * may return fewer frames than it was given; {@link flush} returns the rest, and in total exactly
 * as many frames come out as went in.
 */
export class VoiceRemover {
	private readonly fft = new Fft(FRAME);
	private readonly re = new Float32Array(FRAME);
	private readonly im = new Float32Array(FRAME);
	private readonly inputs: Float32Array[];
	private readonly overlap: Float32Array[];
	/** Recent background power per bin and channel, learned outside the speech passages. */
	private readonly ambient: Float32Array[];
	private inputLength = 0;
	private position = 0;
	/** Frames processed since the start; `position` is reset whenever the buffer is compacted. */
	private frameIndex = 0;
	private origin: number | null = null;
	private received = 0;
	private emitted = 0;
	/** Leading output that only covers the zero padding put in front of the stream. */
	private discard = FRAME - HOP;
	private passageIndex = 0;
	private readonly random: () => number;
	private readonly low = binOf(REMOVE_LOW_HZ);
	private readonly high = binOf(REMOVE_HIGH_HZ);

	constructor(
		private readonly plan: VoicePlan,
		private readonly channels: number,
		seed = 1,
	) {
		this.inputs = Array.from({ length: channels }, () => new Float32Array(FRAME * 8));
		this.overlap = Array.from({ length: channels }, () => new Float32Array(FRAME));
		this.ambient = Array.from({ length: channels }, () => plan.floor.map((level) => level * level));
		// Zero padding in front, so the very first real sample is covered by a full set of frames.
		this.inputLength = FRAME - HOP;
		this.random = createRandom(seed * 2654435761);
	}

	/** True when the plan has nothing to remove, so the audio can bypass the processor entirely. */
	get isEmpty(): boolean {
		return this.plan.passages.length === 0;
	}

	/** 0 = keep, 1 = replace, with a short ramp at both ends of every passage. */
	private maskAt(time: number): number {
		const passages = this.plan.passages;
		while (this.passageIndex < passages.length && passages[this.passageIndex].end + MASK_RAMP_SECONDS < time) {
			this.passageIndex++;
		}
		const passage = passages[this.passageIndex];
		if (!passage) return 0;
		if (time >= passage.start && time <= passage.end) return 1;
		if (time < passage.start) return Math.max(0, 1 - (passage.start - time) / MASK_RAMP_SECONDS);
		return Math.max(0, 1 - (time - passage.end) / MASK_RAMP_SECONDS);
	}

	/**
	 * Feeds `frames` frames of planar audio ([ch0..., ch1..., ...]) that start at `time` seconds
	 * (same clock as the plan) and returns whatever output is complete.
	 */
	process(planar: Float32Array, frames: number, time: number): { data: Float32Array; frames: number } {
		this.origin ??= time;
		this.append(planar, frames);
		this.received += frames;
		return this.drain();
	}

	/** Pushes the tail out through the overlap-add and returns the remaining output. */
	flush(): { data: Float32Array; frames: number } {
		const silence = new Float32Array(FRAME * this.channels);
		this.append(silence, FRAME);
		return this.drain(this.received - this.emitted);
	}

	private append(planar: Float32Array, frames: number): void {
		const needed = this.inputLength + frames;
		for (let channel = 0; channel < this.channels; channel++) {
			let buffer = this.inputs[channel];
			if (needed > buffer.length) {
				const grown = new Float32Array(Math.max(buffer.length * 2, needed));
				grown.set(buffer.subarray(0, this.inputLength));
				buffer = grown;
				this.inputs[channel] = buffer;
			}
			buffer.set(planar.subarray(channel * frames, (channel + 1) * frames), this.inputLength);
		}
		this.inputLength = needed;
	}

	private drain(limit = Infinity): { data: Float32Array; frames: number } {
		const blocks: Float32Array[][] = [];
		let produced = 0;
		while (this.inputLength - this.position >= FRAME) {
			const block = this.processFrame();
			let start = 0;
			if (this.discard > 0) {
				start = Math.min(HOP, this.discard);
				this.discard -= start;
			}
			if (start < HOP) {
				blocks.push(block.map((channel) => channel.subarray(start)));
				produced += HOP - start;
			}
			this.position += HOP;
		}

		if (this.position > FRAME * 4) {
			for (const buffer of this.inputs) buffer.copyWithin(0, this.position, this.inputLength);
			this.inputLength -= this.position;
			this.position = 0;
		}

		const frames = Math.max(0, Math.min(produced, limit));
		const data = new Float32Array(frames * this.channels);
		let written = 0;
		for (const block of blocks) {
			const take = Math.min(block[0].length, frames - written);
			if (take <= 0) break;
			for (let channel = 0; channel < this.channels; channel++) {
				data.set(block[channel].subarray(0, take), channel * frames + written);
			}
			written += take;
		}
		this.emitted += frames;
		return { data, frames };
	}

	/** Runs one STFT frame on every channel and returns the HOP output frames it completed. */
	private processFrame(): Float32Array[] {
		const realSample = this.frameIndex * HOP + FRAME / 2 - (FRAME - HOP);
		this.frameIndex++;
		const mask = this.isEmpty ? 0 : this.maskAt((this.origin ?? 0) + realSample / AUDIO_SAMPLE_RATE);
		const { re, im, plan } = this;
		const output: Float32Array[] = [];

		for (let channel = 0; channel < this.channels; channel++) {
			const input = this.inputs[channel];
			const overlap = this.overlap[channel];
			const ambient = this.ambient[channel];
			if (mask <= 0) {
				if (!this.isEmpty) {
					// Learn what the background sounds like right now, so a passage is filled at the
					// level of the sound around it instead of the clip-wide average - otherwise the
					// fill would audibly dip or swell with the rhythm of the speech.
					for (let index = 0; index < FRAME; index++) {
						re[index] = input[this.position + index] * SQRT_HANN[index];
						im[index] = 0;
					}
					this.fft.transform(re, im);
					for (let bin = this.low; bin <= this.high; bin++) {
						const power = re[bin] * re[bin] + im[bin] * im[bin];
						const ceiling = plan.floor[bin] * plan.floor[bin] * AMBIENT_CEILING;
						ambient[bin] += AMBIENT_ALPHA * (Math.min(power, ceiling) - ambient[bin]);
					}
				}
				for (let index = 0; index < FRAME; index++) {
					const w = SQRT_HANN[index];
					overlap[index] += input[this.position + index] * w * w * OVERLAP_GAIN;
				}
			} else {
				for (let index = 0; index < FRAME; index++) {
					re[index] = input[this.position + index] * SQRT_HANN[index];
					im[index] = 0;
				}
				this.fft.transform(re, im);
				const replaceAll = plan.replaceAll;
				const keep = 1 - mask;
				for (let bin = this.low; bin <= this.high; bin++) {
					const level = Math.sqrt(ambient[bin]);
					const real = re[bin];
					const imaginary = im[bin];
					if (!replaceAll && real * real + imaginary * imaginary <= ambient[bin]) continue;
					const phase = (this.random() * PHASE_TABLE_SIZE) | 0;
					re[bin] = real * keep + PHASE_COS[phase] * level * mask;
					im[bin] = imaginary * keep + PHASE_SIN[phase] * level * mask;
				}
				im[0] = 0;
				im[BINS - 1] = 0;
				for (let bin = 1; bin < BINS - 1; bin++) {
					re[FRAME - bin] = re[bin];
					im[FRAME - bin] = -im[bin];
				}
				this.fft.transform(re, im, true);
				for (let index = 0; index < FRAME; index++) {
					overlap[index] += re[index] * SQRT_HANN[index] * OVERLAP_GAIN;
				}
			}
			const done = overlap.slice(0, HOP);
			overlap.copyWithin(0, HOP);
			overlap.fill(0, FRAME - HOP);
			output.push(done);
		}
		return output;
	}
}
