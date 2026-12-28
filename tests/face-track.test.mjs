/**
 * The part of face privacy that decides which detections are faces and where they are between two
 * examined frames. A mistake here leaves a face visible in the finished video.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HOLD_SECONDS, facesAt, facesChanged, linkFaces, suppressOverlaps } from '../src/lib/face-track.ts';

const face = (x, y, score = 0.95, size = 0.1) => ({ x, y, width: size, height: size, score });
const frames = (...entries) => entries.map(([time, ...faces]) => ({ time, faces }));
const contains = (outer, inner) =>
	outer.x <= inner.x + 1e-9 &&
	outer.y <= inner.y + 1e-9 &&
	outer.x + outer.width >= inner.x + inner.width - 1e-9 &&
	outer.y + outer.height >= inner.y + inner.height - 1e-9;

describe('face tracking', () => {
	it('follows a moving face between two examined frames', () => {
		const tracks = linkFaces(frames([0, face(0.1, 0.2)], [0.25, face(0.18, 0.2)]));
		assert.equal(tracks.length, 1);
		const [halfway] = facesAt(tracks, 0.125);
		assert.ok(contains(halfway, face(0.14, 0.2)));
	});

	it('keeps a face covered while it is not detected for a moment', () => {
		const tracks = linkFaces(frames([0, face(0.4, 0.4)], [0.25], [0.5], [0.75, face(0.42, 0.4)]));
		assert.equal(tracks.length, 1);
		for (const time of [0.2, 0.4, 0.6]) assert.equal(facesAt(tracks, time).length, 1, `uncovered at ${time}s`);
	});

	it('covers a face just before its first and after its last detection, but not for longer', () => {
		const tracks = linkFaces(frames([1, face(0.4, 0.4)], [1.25, face(0.4, 0.4)]));
		assert.equal(facesAt(tracks, 1 - HOLD_SECONDS + 0.01).length, 1);
		assert.equal(facesAt(tracks, 1.25 + HOLD_SECONDS - 0.01).length, 1);
		assert.equal(facesAt(tracks, 1 - HOLD_SECONDS - 0.01).length, 0);
		assert.equal(facesAt(tracks, 1.25 + HOLD_SECONDS + 0.01).length, 0);
	});

	it('lets a weak detection continue a face, but never start one', () => {
		assert.equal(linkFaces(frames([0, face(0.1, 0.1, 0.4)], [0.25, face(0.1, 0.1, 0.4)])).length, 0);
		const [track] = linkFaces(frames([0, face(0.1, 0.1)], [0.25, face(0.11, 0.1, 0.35)]));
		assert.equal(track.keys.length, 2);
	});

	it('ignores an unsure detection in one single frame, and keeps a certain one', () => {
		assert.equal(linkFaces(frames([0], [0.25, face(0.7, 0.3, 0.67)], [0.5])).length, 0);
		assert.equal(linkFaces(frames([0], [0.25, face(0.7, 0.3, 0.95)], [0.5])).length, 1);
	});

	it('keeps neighbouring faces apart', () => {
		const tracks = linkFaces(
			frames([0, face(0.2, 0.3), face(0.32, 0.3)], [0.25, face(0.33, 0.3), face(0.21, 0.3)], [0.5, face(0.22, 0.3), face(0.34, 0.3)]),
		);
		assert.equal(tracks.length, 2);
		for (const { keys } of tracks) assert.ok(Math.abs(keys[0].box.x - keys[2].box.x) < 0.05);
	});

	it('asks for a closer look when a face appears, disappears or moves, not when it stays', () => {
		assert.equal(facesChanged([face(0.2, 0.2)], [face(0.21, 0.2)]), false);
		assert.equal(facesChanged([face(0.2, 0.2)], [face(0.4, 0.2)]), true);
		assert.equal(facesChanged([], [face(0.4, 0.2)]), true);
		assert.equal(facesChanged([face(0.4, 0.2)], []), true);
		assert.equal(facesChanged([face(0.4, 0.2, 0.35)], []), false);
	});

	it('reports each face once, with its most certain box', () => {
		const kept = suppressOverlaps([face(0.2, 0.2, 0.6), face(0.205, 0.2, 0.9), face(0.6, 0.2, 0.7)]);
		assert.deepEqual(kept.map((box) => box.score), [0.9, 0.7]);
	});
});
