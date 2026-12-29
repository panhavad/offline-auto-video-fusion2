import type { ClockPosition } from '../types';
import { createClock, type ClockReading, type ClockZone } from './clock-time';
import { placeOverlay, type FrameRect, type SafeArea } from './safe-area';

/**
 * Burned-in clock: starts at the moment the clip was recorded, as stored in the video file, and
 * counts up with the video. It needs nothing but the file, so it works without a network.
 */
export interface ClockInput extends ClockZone {
	/** Recording time of the first frame shown, in ms since the epoch. */
	startTime: number;
	position: ClockPosition;
	/** Height of the digits as a percentage of the frame's short edge. */
	size: number;
	showDate: boolean;
	safeArea?: SafeArea | null;
	/** Areas the clock slides away from (title, mini map), as fractions of the frame. */
	avoid?: (FrameRect | null)[];
}

type DrawingContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const FONT_FAMILY = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
const DATE_SCALE = 0.36;
const DIGITS = '0123456789';

export class ClockOverlay {
	private readonly read: (seconds: number) => ClockReading;
	private readonly canvas: OffscreenCanvas;
	private readonly context: OffscreenCanvasRenderingContext2D;
	private readonly digitSize: number;
	private readonly dateSize: number;
	/** Every digit gets the same width, so the clock does not wobble as it counts. */
	private readonly digitWidth: number;
	private readonly colonWidth: number;
	private readonly padding: number;
	private readonly x: number;
	private readonly y: number;
	private shown = '';

	constructor(
		private readonly input: ClockInput,
		private readonly frameWidth: number,
		private readonly frameHeight: number,
	) {
		this.read = createClock(input.startTime, input);
		const measure = new OffscreenCanvas(1, 1).getContext('2d');
		if (!measure) throw new Error('Could not create a 2D rendering context.');
		const sample = this.read(0);

		const layout = (digitSize: number) => {
			const dateSize = Math.max(9, digitSize * DATE_SCALE);
			const padding = digitSize * 0.28;
			measure.font = this.digitFont(digitSize);
			const digitWidth = Math.max(...[...DIGITS].map((digit) => measure.measureText(digit).width));
			const colonWidth = measure.measureText(':').width * 1.15;
			measure.font = this.dateFont(dateSize);
			// The date may change at midnight, and another day can be a little wider.
			const dateWidth = input.showDate ? measure.measureText(sample.date).width * 1.12 : 0;
			const width = Math.max(digitWidth * 6 + colonWidth * 2, dateWidth) + padding * 2;
			const height = digitSize + (input.showDate ? dateSize * 1.35 : 0) + padding * 1.3;
			return { digitSize, dateSize, padding, digitWidth, colonWidth, width, height };
		};

		const wanted = Math.max(12, (Math.min(frameWidth, frameHeight) * input.size) / 100);
		const safe = input.safeArea;
		const room = frameWidth * (1 - Math.max(0.04, safe?.left ?? 0) - Math.max(0.04, safe?.right ?? 0));
		let fitted = layout(wanted);
		if (fitted.width > room) fitted = layout((wanted * room) / fitted.width);

		this.digitSize = fitted.digitSize;
		this.dateSize = fitted.dateSize;
		this.padding = fitted.padding;
		this.digitWidth = fitted.digitWidth;
		this.colonWidth = fitted.colonWidth;
		this.canvas = new OffscreenCanvas(Math.ceil(fitted.width), Math.ceil(fitted.height));
		const context = this.canvas.getContext('2d');
		if (!context) throw new Error('Could not create a 2D rendering context.');
		this.context = context;

		const place = placeOverlay({
			width: this.canvas.width,
			height: this.canvas.height,
			frameWidth,
			frameHeight,
			position: input.position,
			safeArea: safe,
			avoid: input.avoid,
		});
		this.x = place.x;
		this.y = place.y;
	}

	/** Where the clock sits, as fractions of the frame. */
	get frameRect(): FrameRect {
		return {
			x: this.x / this.frameWidth,
			y: this.y / this.frameHeight,
			width: this.canvas.width / this.frameWidth,
			height: this.canvas.height / this.frameHeight,
		};
	}

	draw(context: DrawingContext, seconds: number): void {
		const reading = this.read(seconds);
		const key = `${reading.date} ${reading.time}`;
		if (key !== this.shown) {
			this.render(reading);
			this.shown = key;
		}
		context.drawImage(this.canvas, this.x, this.y);
	}

	private digitFont(size: number): string {
		return `700 ${size}px ${FONT_FAMILY}`;
	}

	private dateFont(size: number): string {
		return `600 ${size}px ${FONT_FAMILY}`;
	}

	private render({ time, date }: ClockReading): void {
		const { context, canvas } = this;
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.fillStyle = 'rgba(10, 18, 16, 0.55)';
		context.beginPath();
		context.roundRect(0, 0, canvas.width, canvas.height, this.digitSize * 0.2);
		context.fill();

		context.fillStyle = '#ffffff';
		context.textAlign = 'center';
		context.textBaseline = 'middle';
		context.font = this.digitFont(this.digitSize);
		let x = (canvas.width - this.digitWidth * 6 - this.colonWidth * 2) / 2;
		const middle = this.padding * 0.65 + this.digitSize / 2;
		for (const character of time) {
			const width = character === ':' ? this.colonWidth : this.digitWidth;
			// The colon sits on the baseline; raised a little it is centred between the digits.
			context.fillText(character, x + width / 2, character === ':' ? middle - this.digitSize * 0.07 : middle);
			x += width;
		}
		if (this.input.showDate) {
			context.font = this.dateFont(this.dateSize);
			context.fillStyle = 'rgba(255, 255, 255, 0.88)';
			context.fillText(date, canvas.width / 2, middle + this.digitSize / 2 + this.dateSize * 0.6, canvas.width - this.padding);
		}
	}
}
