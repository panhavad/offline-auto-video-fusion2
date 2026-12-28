/**
 * Turns per-frame face detections into continuous tracks. Pure geometry without any browser API,
 * so it can be tested on its own.
 *
 * All boxes are fractions of the picture (0..1 on both axes), which keeps them valid at whatever
 * size the frame is later drawn.
 */

export interface FaceBox {
	x: number;
	y: number;
	width: number;
	height: number;
	/** Confidence of the detector, 0..1. */
	score: number;
}

/** Everything the detector reported for one frame. */
export interface FaceKeyframe {
	/** Source timestamp in seconds. */
	time: number;
	faces: FaceBox[];
}

/** One face followed through a clip. */
export interface FaceTrack {
	keys: { time: number; box: FaceBox }[];
}

/**
 * A face must reach this confidence once to be believed. Weaker detections only ever continue a
 * believed face, which is what keeps it covered while it turns away or blurs with motion.
 */
export const CONFIDENT_SCORE = 0.5;

/** A face seen in a single frame only has to be this certain, or it is taken for a false alarm. */
const LONE_FACE_SCORE = 0.8;

/** Longest dropout, in seconds, that is bridged when a face disappears and comes back. */
const MAX_GAP_SECONDS = 1;

/** A face stays covered this long before its first and after its last detection. */
export const HOLD_SECONDS = 0.3;

/** Overlap below which two boxes are only the same face if their centres are still close. */
const MIN_LINK_OVERLAP = 0.1;

/** Largest centre distance, in face sizes, at which two boxes may still be the same face. */
const MAX_LINK_DISTANCE = 0.9;

/** Overlap at which a face counts as "has not moved" between two samples. */
const STEADY_OVERLAP = 0.45;

/** How much a moving face's box grows between two samples, as a fraction of the distance moved. */
const MOTION_SLACK = 0.35;

export const overlapOf = (a: FaceBox, b: FaceBox): number => {
	const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
	const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
	if (width <= 0 || height <= 0) return 0;
	const shared = width * height;
	return shared / (a.width * a.height + b.width * b.height - shared);
};

/** Keeps the best of every group of overlapping boxes. */
export const suppressOverlaps = (boxes: FaceBox[], maxOverlap = 0.4): FaceBox[] => {
	const kept: FaceBox[] = [];
	for (const box of [...boxes].sort((a, b) => b.score - a.score)) {
		if (kept.every((other) => overlapOf(box, other) <= maxOverlap)) kept.push(box);
	}
	return kept;
};

/** How likely two boxes are the same face: 0 for not at all, higher for a better match. */
const similarity = (a: FaceBox, b: FaceBox): number => {
	const overlap = overlapOf(a, b);
	if (overlap >= MIN_LINK_OVERLAP) return 1 + overlap;
	const ratio = Math.min(a.height, b.height) / Math.max(a.height, b.height);
	if (ratio < 0.5) return 0;
	const dx = (a.x + a.width / 2 - b.x - b.width / 2) / ((a.width + b.width) / 2);
	const dy = (a.y + a.height / 2 - b.y - b.height / 2) / ((a.height + b.height) / 2);
	const distance = Math.hypot(dx, dy);
	return distance < MAX_LINK_DISTANCE ? 1 - distance / MAX_LINK_DISTANCE : 0;
};

/** Whether something happened between two samples that is worth looking at the frames in between. */
export const facesChanged = (before: FaceBox[], after: FaceBox[]): boolean => {
	const unmatched = (from: FaceBox[], to: FaceBox[]) =>
		from.some((face) => face.score >= CONFIDENT_SCORE && !to.some((other) => overlapOf(face, other) >= STEADY_OVERLAP));
	return unmatched(before, after) || unmatched(after, before);
};

/** Links detections (ascending in time) into tracks and drops the ones that were never convincing. */
export const linkFaces = (keyframes: FaceKeyframe[]): FaceTrack[] => {
	const tracks: FaceTrack[] = [];
	for (const { time, faces } of keyframes) {
		const candidates: { track: FaceTrack; face: FaceBox; value: number }[] = [];
		for (const track of tracks) {
			const last = track.keys[track.keys.length - 1];
			if (time - last.time > MAX_GAP_SECONDS) continue;
			for (const face of faces) {
				const value = similarity(last.box, face);
				if (value > 0) candidates.push({ track, face, value });
			}
		}
		candidates.sort((a, b) => b.value - a.value);

		const taken = new Set<FaceTrack | FaceBox>();
		for (const { track, face } of candidates) {
			if (taken.has(track) || taken.has(face)) continue;
			taken.add(track);
			taken.add(face);
			track.keys.push({ time, box: face });
		}
		for (const face of faces) {
			if (!taken.has(face)) tracks.push({ keys: [{ time, box: face }] });
		}
	}
	return tracks.filter(({ keys }) => {
		const best = Math.max(...keys.map((key) => key.box.score));
		return best >= (keys.length > 1 ? CONFIDENT_SCORE : LONE_FACE_SCORE);
	});
};

const between = (a: FaceBox, b: FaceBox, progress: number): FaceBox => {
	const mix = (from: number, to: number) => from + (to - from) * progress;
	const width = mix(a.width, b.width);
	const height = mix(a.height, b.height);
	const centerX = mix(a.x + a.width / 2, b.x + b.width / 2);
	const centerY = mix(a.y + a.height / 2, b.y + b.height / 2);
	// A face rarely moves in a perfectly straight line, so it gets some slack halfway.
	const slack = MOTION_SLACK * 4 * progress * (1 - progress);
	const wide = width + slack * Math.abs(a.x + a.width / 2 - b.x - b.width / 2);
	const tall = height + slack * Math.abs(a.y + a.height / 2 - b.y - b.height / 2);
	return {
		x: centerX - wide / 2,
		y: centerY - tall / 2,
		width: wide,
		height: tall,
		score: mix(a.score, b.score),
	};
};

/** Where every tracked face is at `time`, interpolated between the frames it was detected in. */
export const facesAt = (tracks: FaceTrack[], time: number): FaceBox[] => {
	const faces: FaceBox[] = [];
	for (const { keys } of tracks) {
		const first = keys[0];
		const last = keys[keys.length - 1];
		if (time < first.time - HOLD_SECONDS || time > last.time + HOLD_SECONDS) continue;
		if (time <= first.time) {
			faces.push(first.box);
			continue;
		}
		if (time >= last.time) {
			faces.push(last.box);
			continue;
		}
		let low = 0;
		let high = keys.length - 1;
		while (high - low > 1) {
			const middle = (low + high) >> 1;
			if (keys[middle].time <= time) low = middle;
			else high = middle;
		}
		const a = keys[low];
		const b = keys[high];
		faces.push(between(a.box, b.box, (time - a.time) / (b.time - a.time)));
	}
	return faces;
};
