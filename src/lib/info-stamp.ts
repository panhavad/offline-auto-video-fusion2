import type { ClipStampInfo, GeoPoint, InfoStampPosition, MergeSettings, WeatherInfo } from '../types';
import type { FrameRect, SafeArea } from './safe-area';

/**
 * Burned-in "where and when" stamp: the clip's recording time (ticking with the video, in the
 * recording place's own time zone), the place, and the weather at that hour. Each line can be
 * switched on separately.
 */
export interface InfoStampInput {
	showTime: boolean;
	showLocation: boolean;
	showWeather: boolean;
	position: InfoStampPosition;
	/** Wall-clock time of the clip's first frame in ms since the epoch, or null when unknown. */
	startTime: number | null;
	info: ClipStampInfo | null;
	/** Frame edges covered by a social app's interface; the stamp stays inside the rest. */
	safeArea?: SafeArea | null;
	/** Areas the stamp slides away from (title, mini map), as fractions of the frame. */
	avoid?: (FrameRect | null)[];
}

type DrawingContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const stampEnabled = (
	settings: Pick<MergeSettings, 'stampShowTime' | 'stampShowLocation' | 'stampShowWeather'>,
): boolean => settings.stampShowTime || settings.stampShowLocation || settings.stampShowWeather;

/** WMO weather interpretation codes as used by Open-Meteo. */
const WEATHER_CODES: Record<number, [icon: string, text: string]> = {
	0: ['☀️', 'Clear sky'],
	1: ['🌤️', 'Mainly clear'],
	2: ['⛅', 'Partly cloudy'],
	3: ['☁️', 'Overcast'],
	45: ['🌫️', 'Fog'],
	48: ['🌫️', 'Freezing fog'],
	51: ['🌦️', 'Light drizzle'],
	53: ['🌦️', 'Drizzle'],
	55: ['🌧️', 'Heavy drizzle'],
	56: ['🌧️', 'Freezing drizzle'],
	57: ['🌧️', 'Freezing drizzle'],
	61: ['🌦️', 'Light rain'],
	63: ['🌧️', 'Rain'],
	65: ['🌧️', 'Heavy rain'],
	66: ['🌧️', 'Freezing rain'],
	67: ['🌧️', 'Freezing rain'],
	71: ['🌨️', 'Light snow'],
	73: ['🌨️', 'Snow'],
	75: ['❄️', 'Heavy snow'],
	77: ['🌨️', 'Snow grains'],
	80: ['🌦️', 'Rain showers'],
	81: ['🌧️', 'Rain showers'],
	82: ['⛈️', 'Violent showers'],
	85: ['🌨️', 'Snow showers'],
	86: ['❄️', 'Heavy snow showers'],
	95: ['⛈️', 'Thunderstorm'],
	96: ['⛈️', 'Thunderstorm with hail'],
	99: ['⛈️', 'Thunderstorm with hail'],
};

export const describeWeather = (weather: WeatherInfo): { icon: string; text: string } => {
	const [icon, text] = WEATHER_CODES[weather.code] ?? ['🌡️', 'Weather'];
	return { icon, text };
};

/** "24°C · Partly cloudy · 💧 60% · 💨 12 km/h" */
export const formatWeather = (weather: WeatherInfo): string => {
	const { text } = describeWeather(weather);
	return (
		`${Math.round(weather.temperature)}°C · ${text}` +
		(weather.humidity !== null ? ` · 💧 ${Math.round(weather.humidity)}%` : '') +
		(weather.windSpeed !== null ? ` · 💨 ${Math.round(weather.windSpeed)} km/h` : '')
	);
};

export const formatCoordinates = (point: GeoPoint): string =>
	`${Math.abs(point.latitude).toFixed(4)}° ${point.latitude >= 0 ? 'N' : 'S'}, ` +
	`${Math.abs(point.longitude).toFixed(4)}° ${point.longitude >= 0 ? 'E' : 'W'}`;

const createFormatter = (options: Intl.DateTimeFormatOptions, timeZone: string | null): Intl.DateTimeFormat => {
	try {
		return new Intl.DateTimeFormat(undefined, { ...options, timeZone: timeZone ?? undefined });
	} catch {
		// An unknown zone name must not cost the stamp; this device's zone is the next best thing.
		return new Intl.DateTimeFormat(undefined, options);
	}
};

const FONT_FAMILY = '"Segoe UI", system-ui, sans-serif, "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji"';

interface StampLine {
	icon: string;
	/** Fixed text, or null for the ticking clock. */
	text: string | null;
}

export class InfoStamp {
	private readonly lines: StampLine[] = [];
	private readonly dateFormat: Intl.DateTimeFormat;
	private readonly timeFormat: Intl.DateTimeFormat;
	private readonly fontSize: number;
	private readonly lineHeight: number;
	private readonly paddingX: number;
	private readonly paddingY: number;
	private readonly width: number = 0;
	private readonly height: number = 0;
	private readonly x: number = 0;
	private readonly y: number = 0;
	private cache: OffscreenCanvas | null = null;
	private cacheKey = '';

	constructor(
		private readonly input: InfoStampInput,
		frameWidth: number,
		frameHeight: number,
	) {
		const info = input.info;
		const timeZone = info?.timeZone ?? null;
		this.dateFormat = createFormatter({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }, timeZone);
		this.timeFormat = createFormatter(
			{ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short' },
			timeZone,
		);

		if (input.showTime && input.startTime !== null && Number.isFinite(input.startTime)) {
			this.lines.push({ icon: '🕒', text: null });
		}
		if (input.showLocation) {
			const place = info?.placeName ?? (info?.location ? formatCoordinates(info.location) : null);
			if (place) this.lines.push({ icon: '📍', text: place });
		}
		if (input.showWeather && info?.weather) {
			this.lines.push({ icon: describeWeather(info.weather).icon, text: formatWeather(info.weather) });
		}

		this.fontSize = Math.max(10, Math.round(Math.min(frameWidth, frameHeight) * 0.03));
		this.lineHeight = Math.round(this.fontSize * 1.45);
		this.paddingX = Math.round(this.fontSize * 0.8);
		this.paddingY = Math.round(this.fontSize * 0.5);
		if (this.lines.length === 0) return;

		const margin = Math.round(Math.min(frameWidth, frameHeight) * 0.035);
		const safe = input.safeArea;
		const inset = (fraction: number | undefined, edge: number) =>
			safe && fraction !== undefined ? Math.max(margin, Math.round(edge * fraction)) : margin;
		const left = inset(safe?.left, frameWidth);
		const right = inset(safe?.right, frameWidth);
		const top = inset(safe?.top, frameHeight);
		const bottom = inset(safe?.bottom, frameHeight);

		const measure = new OffscreenCanvas(1, 1).getContext('2d');
		let textWidth = 0;
		if (measure) {
			measure.font = this.font;
			for (const line of this.lines) {
				const samples = line.text === null
					? [this.clockText(0), this.clockText(0).replace(/\d/g, '8')]
					: [line.text];
				for (const sample of samples) {
					textWidth = Math.max(textWidth, measure.measureText(`${line.icon}  ${sample}`).width);
				}
			}
		}
		// A little slack: emoji fallback fonts can measure slightly differently from canvas to canvas.
		this.width = Math.round(Math.min(frameWidth - left - right, textWidth * 1.04 + this.fontSize + this.paddingX * 2));
		this.height = Math.round(this.lines.length * this.lineHeight + this.paddingY * 2);

		const atBottom = input.position.startsWith('bottom');
		this.x = input.position.endsWith('right') ? frameWidth - this.width - right : left;
		let y = atBottom ? frameHeight - this.height - bottom : top;
		// Slide along the stamp's own edge until it no longer covers the title or the mini map.
		const gap = Math.round(margin * 0.4);
		const avoid = (input.avoid ?? []).filter((rect): rect is FrameRect => rect !== null);
		for (let pass = 0; pass < avoid.length + 1; pass++) {
			let moved = false;
			for (const rect of avoid) {
				const ax = rect.x * frameWidth;
				const ay = rect.y * frameHeight;
				const ar = ax + rect.width * frameWidth;
				const ab = ay + rect.height * frameHeight;
				const overlaps = this.x < ar && this.x + this.width > ax && y < ab && y + this.height > ay;
				if (!overlaps) continue;
				y = atBottom ? ay - this.height - gap : ab + gap;
				moved = true;
			}
			if (!moved) break;
		}
		this.y = Math.round(Math.min(Math.max(0, y), frameHeight - this.height));
	}

	private get font(): string {
		return `600 ${this.fontSize}px ${FONT_FAMILY}`;
	}

	/** True when at least one line has something to show. */
	get isEmpty(): boolean {
		return this.lines.length === 0;
	}

	/** Where the stamp sits, as fractions of the frame. */
	frameRectIn(frameWidth: number, frameHeight: number): FrameRect | null {
		if (this.isEmpty) return null;
		return { x: this.x / frameWidth, y: this.y / frameHeight, width: this.width / frameWidth, height: this.height / frameHeight };
	}

	private clockText(seconds: number): string {
		const time = new Date((this.input.startTime ?? 0) + Math.max(0, seconds) * 1000);
		return `${this.dateFormat.format(time)} · ${this.timeFormat.format(time)}`;
	}

	private render(clock: string): OffscreenCanvas {
		const canvas = this.cache ?? new OffscreenCanvas(Math.max(1, this.width), Math.max(1, this.height));
		const context = canvas.getContext('2d');
		if (!context) return canvas;
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.fillStyle = 'rgba(10, 18, 16, 0.62)';
		context.beginPath();
		context.roundRect(0, 0, this.width, this.height, Math.round(this.fontSize * 0.55));
		context.fill();
		context.font = this.font;
		context.textBaseline = 'middle';
		context.textAlign = 'left';
		context.shadowColor = 'rgba(0, 0, 0, 0.6)';
		context.shadowBlur = Math.max(1, this.fontSize * 0.15);
		context.fillStyle = '#ffffff';
		const maxWidth = this.width - this.paddingX * 2;
		this.lines.forEach((line, index) => {
			const text = `${line.icon}  ${line.text ?? clock}`;
			const y = this.paddingY + this.lineHeight * (index + 0.5);
			context.fillText(fitText(context, text, maxWidth), this.paddingX, y);
		});
		return canvas;
	}

	draw(context: DrawingContext, seconds: number): void {
		if (this.isEmpty) return;
		const clock = this.lines.some((line) => line.text === null) ? this.clockText(seconds) : '';
		if (!this.cache || clock !== this.cacheKey) {
			this.cache = this.render(clock);
			this.cacheKey = clock;
		}
		context.drawImage(this.cache, this.x, this.y);
	}
}

/** Shortens `text` with an ellipsis until it fits, instead of squashing the glyphs. */
const fitText = (context: DrawingContext, text: string, maxWidth: number): string => {
	if (context.measureText(text).width <= maxWidth) return text;
	let end = text.length;
	while (end > 1 && context.measureText(`${text.slice(0, end)}…`).width > maxWidth) end--;
	return `${text.slice(0, end)}…`;
};
