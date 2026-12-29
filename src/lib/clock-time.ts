/**
 * What the burned-in clock shows at a moment of a clip. Free of imports and browser drawing APIs,
 * so it can be tested on its own.
 */
export interface ClockZone {
	/** Offset from UTC the camera stored with the recording time, in minutes, or null when it did not. */
	utcOffsetMinutes: number | null;
	/** IANA zone of the recording place, used when the camera stored no offset. */
	timeZone: string | null;
}

export interface ClockReading {
	/** "14:03:27" */
	time: string;
	/** "Sat, Apr 28, 2018", in the language of this device. */
	date: string;
}

const DATE_FORMAT: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
const TIME_FORMAT: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' };

/** The offset as a time zone name `Intl` understands and labels, e.g. `+07:00` (shown as GMT+7). */
export const offsetZoneName = (minutes: number): string => {
	const part = (value: number) => String(Math.floor(value)).padStart(2, '0');
	return `${minutes < 0 ? '-' : '+'}${part(Math.abs(minutes) / 60)}:${part(Math.abs(minutes) % 60)}`;
};

/**
 * Returns a function that reads the clock `seconds` into a clip that started at `startTime`. The
 * clock runs on the place's own wall time: the camera's offset first, then the zone of the place,
 * then this device's zone.
 */
export const createClock = (startTime: number, zone: ClockZone): ((seconds: number) => ClockReading) => {
	const offsetMs = (zone.utcOffsetMinutes ?? 0) * 60_000;
	// A fixed offset has no zone name, so the time is moved by it and then read as UTC.
	const formatters = (timeZone: string | undefined) => ({
		date: new Intl.DateTimeFormat(undefined, { ...DATE_FORMAT, timeZone }),
		time: new Intl.DateTimeFormat('en-GB', { ...TIME_FORMAT, timeZone }),
	});
	let format: ReturnType<typeof formatters>;
	try {
		format = formatters(zone.utcOffsetMinutes !== null ? 'UTC' : zone.timeZone ?? undefined);
	} catch {
		// An unknown zone name must not cost the clock; this device's zone is the next best thing.
		format = formatters(undefined);
	}
	return (seconds) => {
		// Frame times such as 0.9999999 belong to the second they round to.
		const at = new Date(startTime + offsetMs + Math.round(Math.max(0, seconds) * 1000));
		return { time: format.time.format(at), date: format.date.format(at) };
	};
};
