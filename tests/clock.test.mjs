/** The burned-in clock must start at the recording time stored in the file and run with the video. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createClock, offsetZoneName } from '../src/lib/clock-time.ts';
import { parseCreationDateTag, readMetadataUtcOffset } from '../src/lib/video-date.ts';

const tag = (text) => ({ 'com.apple.quicktime.creationdate': text });
const clockFrom = (text) =>
	createClock(parseCreationDateTag(text), { utcOffsetMinutes: readMetadataUtcOffset(tag(text)), timeZone: null });

describe('clock on the video', () => {
	it('starts at the wall time the camera showed, whatever zone this device is in', () => {
		assert.equal(clockFrom('2026-08-22T08:34:25+0900')(0).time, '08:34:25');
		assert.equal(clockFrom('2026-08-22T08:34:25-03:30')(0).time, '08:34:25');
	});

	it('counts up with the video', () => {
		const clock = clockFrom('2026-08-22T08:34:25+0900');
		assert.deepEqual([0.5, 0.999, 1, 34.9, 35, 3600].map((at) => clock(at).time), [
			'08:34:25', '08:34:25', '08:34:26', '08:34:59', '08:35:00', '09:34:25',
		]);
		// 29.97 fps frame times land a hair before the second they stand for.
		assert.equal(clock(0.99999999).time, '08:34:26');
	});

	it('moves on to the next day at midnight', () => {
		const clock = clockFrom('2026-12-31T23:59:58+0700');
		assert.equal(clock(1).time, '23:59:59');
		assert.equal(clock(2).time, '00:00:00');
		assert.match(clock(1).date, /31.*2026|2026.*31/);
		assert.match(clock(2).date, /2027/);
	});

	it('names an offset the way the time zone label of the stamp needs it', () => {
		assert.equal(offsetZoneName(540), '+09:00');
		assert.equal(offsetZoneName(-210), '-03:30');
	});

	it('uses the zone of the place when the camera stored no offset, and survives an unknown one', () => {
		const start = Date.UTC(2026, 0, 1, 12, 0, 0);
		assert.equal(readMetadataUtcOffset(tag('2026-01-01T12:00:00Z')), null);
		assert.equal(createClock(start, { utcOffsetMinutes: null, timeZone: 'Asia/Tokyo' })(0).time, '21:00:00');
		assert.match(createClock(start, { utcOffsetMinutes: null, timeZone: 'Nowhere/City' })(0).time, /^\d\d:00:00$/);
	});
});
