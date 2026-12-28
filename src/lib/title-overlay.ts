import type { MergeSettings, TextStyle } from '../types';
import type { SafeArea } from './safe-area';

export interface TitleOverlay {
	canvas: OffscreenCanvas;
	x: number;
	y: number;
}

type TitleSettings = Pick<MergeSettings, 'title' | 'titlePosition' | 'titleColor' | 'titleScale' | 'titleShadow'> & {
	textStyle?: TextStyle;
};

export const TEXT_STYLE_LABELS: Record<TextStyle, string> = {
	classic: 'Classic',
	bold: 'Bold outline (TikTok)',
	caption: 'Caption box',
	neon: 'Neon glow',
	meme: 'Meme (Impact)',
	pop: 'Pop 3D',
};

interface StyleSpec {
	weight: number;
	family: string;
	uppercase: boolean;
	lineHeight: number;
	/** Outline width as a fraction of the font size; 0 for none. */
	stroke: number;
	strokeColor: string;
	/** Rounded box behind every line, as in the caption stickers of TikTok and Reels. */
	box: boolean;
	glow: boolean;
	/** Stacked offset copies that give the text a solid extruded edge. */
	depth: boolean;
	/** Lines are aligned to the side the title is anchored to; classic keeps them left-aligned. */
	alignToPosition: boolean;
}

const HEAVY_FAMILY = '"Arial Black", "Segoe UI Black", "Helvetica Neue", Arial, system-ui, sans-serif';
const UI_FAMILY = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';

const BASE_STYLE: StyleSpec = {
	weight: 600,
	family: UI_FAMILY,
	uppercase: false,
	lineHeight: 1.25,
	stroke: 0,
	strokeColor: '#000000',
	box: false,
	glow: false,
	depth: false,
	alignToPosition: true,
};

const STYLES: Record<TextStyle, StyleSpec> = {
	classic: { ...BASE_STYLE, alignToPosition: false },
	bold: { ...BASE_STYLE, weight: 900, family: HEAVY_FAMILY, lineHeight: 1.15, stroke: 0.16 },
	caption: { ...BASE_STYLE, weight: 800, lineHeight: 1.45, box: true },
	neon: { ...BASE_STYLE, weight: 700, uppercase: true, lineHeight: 1.3, stroke: 0.035, strokeColor: '#FFFFFF', glow: true },
	meme: {
		...BASE_STYLE,
		weight: 400,
		family: 'Impact, "Anton", "Haettenschweiler", "Arial Narrow Bold", "Arial Black", sans-serif',
		uppercase: true,
		lineHeight: 1.1,
		stroke: 0.12,
	},
	pop: { ...BASE_STYLE, weight: 900, family: HEAVY_FAMILY, uppercase: true, lineHeight: 1.2, stroke: 0.06, strokeColor: '#111111', depth: true },
};

const parseHex = (color: string): [number, number, number] | null => {
	const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim());
	if (!match) return null;
	return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
};

/** Black or white, whichever reads better on `color`. */
const contrastingText = (color: string): string => {
	const rgb = parseHex(color);
	if (!rgb) return '#000000';
	const [r, g, b] = rgb.map((part) => part / 255);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#000000' : '#FFFFFF';
};

/** A darker shade of `color`, used for the extruded edge of the pop style. */
const shade = (color: string, factor: number): string => {
	const rgb = parseHex(color);
	if (!rgb) return '#000000';
	const [r, g, b] = rgb.map((part) => Math.round(part * factor));
	return `rgb(${r}, ${g}, ${b})`;
};

const roundedRect = (
	context: OffscreenCanvasRenderingContext2D,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number,
) => {
	const r = Math.min(radius, width / 2, height / 2);
	context.beginPath();
	context.moveTo(x + r, y);
	context.arcTo(x + width, y, x + width, y + height, r);
	context.arcTo(x + width, y + height, x, y + height, r);
	context.arcTo(x, y + height, x, y, r);
	context.arcTo(x, y, x + width, y, r);
	context.closePath();
};

const styleOf = (settings: TitleSettings): StyleSpec => STYLES[settings.textStyle ?? 'classic'] ?? STYLES.classic;

const fontOf = (style: StyleSpec, fontSize: number): string => `${style.weight} ${fontSize}px ${style.family}`;

/** The lines the user typed, trimmed and in the case the style asks for. */
const titleLines = (settings: TitleSettings, style: StyleSpec): string[] =>
	settings.title
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => (style.uppercase ? line.toUpperCase() : line));

interface RasterizedTitle {
	canvas: OffscreenCanvas;
	/** Transparent border around the text that leaves room for shadow, glow and outline. */
	pad: number;
	/** Middle of the visible glyphs (or of the caption box), measured from the canvas' top edge. */
	centerY: number;
}

/** Draws the title's lines in its style onto a canvas of their own. */
const rasterizeTitle = (
	settings: TitleSettings,
	style: StyleSpec,
	lines: string[],
	fontSize: number,
	align: string,
): RasterizedTitle | null => {
	const font = fontOf(style, fontSize);
	const lineHeight = Math.round(fontSize * style.lineHeight);
	const blur = settings.titleShadow ? Math.round(fontSize * 0.3) : 0;
	const strokeWidth = style.stroke > 0 ? Math.max(1, Math.round(fontSize * style.stroke)) : 0;
	const glowBlur = style.glow ? Math.round(fontSize * 0.6) : 0;
	const depth = style.depth ? Math.max(2, Math.round(fontSize * 0.09)) : 0;
	const boxPadX = style.box ? Math.round(fontSize * 0.45) : 0;
	const pad = Math.max(blur * 2, glowBlur * 2, strokeWidth + blur, depth + blur) + boxPadX + 4;

	const measurer = new OffscreenCanvas(8, 8).getContext('2d');
	if (!measurer) return null;
	measurer.font = font;
	const lineWidths = lines.map((line) => Math.ceil(measurer.measureText(line).width));
	const textWidth = Math.max(...lineWidths);

	const canvas = new OffscreenCanvas(
		Math.max(1, textWidth + pad * 2 + depth),
		Math.max(1, lineHeight * lines.length + pad * 2 + depth),
	);
	const context = canvas.getContext('2d');
	if (!context) return null;

	const lineX = (index: number) => {
		if (align === 'center') return pad + Math.round((textWidth - lineWidths[index]) / 2);
		if (align === 'right') return pad + textWidth - lineWidths[index];
		return pad;
	};

	context.font = font;
	context.textBaseline = 'top';
	context.textAlign = 'left';
	context.lineJoin = 'round';

	const applyShadow = () => {
		if (blur > 0) {
			context.shadowColor = 'rgba(0, 0, 0, 0.75)';
			context.shadowBlur = blur;
			context.shadowOffsetY = Math.round(fontSize * 0.05);
		}
	};
	const clearShadow = () => {
		context.shadowColor = 'transparent';
		context.shadowBlur = 0;
		context.shadowOffsetY = 0;
	};

	lines.forEach((line, index) => {
		const x = lineX(index);
		const y = pad + index * lineHeight;
		context.save();

		if (style.box) {
			applyShadow();
			context.fillStyle = settings.titleColor;
			const inset = Math.round(lineHeight * 0.04);
			roundedRect(context, x - boxPadX, y + inset, lineWidths[index] + boxPadX * 2, lineHeight - inset * 2, Math.round(fontSize * 0.3));
			context.fill();
			clearShadow();
			context.fillStyle = contrastingText(settings.titleColor);
			// "top" sits above the glyphs' optical centre, so the text is nudged into the box middle.
			context.fillText(line, x, y + Math.round((lineHeight - fontSize) / 2));
		} else if (style.glow) {
			context.shadowColor = settings.titleColor;
			context.fillStyle = settings.titleColor;
			for (const glow of [glowBlur, glowBlur / 2, glowBlur / 4]) {
				context.shadowBlur = glow;
				context.fillText(line, x, y);
			}
			clearShadow();
			context.lineWidth = strokeWidth;
			context.strokeStyle = style.strokeColor;
			context.strokeText(line, x, y);
			context.fillText(line, x, y);
		} else {
			applyShadow();
			context.lineWidth = strokeWidth * 2;
			context.strokeStyle = style.strokeColor;
			if (depth > 0) {
				context.fillStyle = shade(settings.titleColor, 0.35);
				for (let step = depth; step > 0; step--) {
					context.strokeText(line, x + step, y + step);
					context.fillText(line, x + step, y + step);
					clearShadow();
				}
			}
			if (strokeWidth > 0) {
				context.strokeText(line, x, y);
				clearShadow();
			}
			context.fillStyle = settings.titleColor;
			context.fillText(line, x, y);
		}

		context.restore();
	});

	const lastLineTop = pad + (lines.length - 1) * lineHeight;
	const first = context.measureText(lines[0]);
	const last = context.measureText(lines[lines.length - 1]);
	const inkTop = style.box ? pad : pad - first.actualBoundingBoxAscent;
	const inkBottom = style.box ? lastLineTop + lineHeight : lastLineTop + last.actualBoundingBoxDescent;
	return { canvas, pad, centerY: (inkTop + inkBottom) / 2 };
};

/**
 * Rasterises the title once; the result is blitted onto every frame. Each {@link TextStyle} uses
 * only fonts that ship with the operating system, so the styles keep working offline. With a
 * `safeArea` the title keeps clear of the interface a social app draws over the video.
 */
export function renderTitleOverlay(
	settings: TitleSettings,
	width: number,
	height: number,
	safeArea: SafeArea | null = null,
): TitleOverlay | null {
	const style = styleOf(settings);
	const lines = titleLines(settings, style);
	if (lines.length === 0) return null;

	const [vertical, horizontal] = settings.titlePosition.split('-');
	const fontSize = Math.max(10, Math.round((height * settings.titleScale) / 100));
	const title = rasterizeTitle(settings, style, lines, fontSize, style.alignToPosition ? horizontal : 'left');
	if (!title) return null;
	const { canvas, pad } = title;

	const margin = Math.round(Math.min(width, height) * 0.04);
	const inset = (fraction: number | undefined, edge: number) =>
		safeArea && fraction !== undefined ? Math.max(margin, Math.round(edge * fraction)) : margin;
	const left = inset(safeArea?.left, width);
	const right = inset(safeArea?.right, width);
	const top = inset(safeArea?.top, height);
	const bottom = inset(safeArea?.bottom, height);
	let x = left - pad;
	if (horizontal === 'center') x = Math.round((width - canvas.width) / 2);
	else if (horizontal === 'right') x = width - canvas.width - right + pad;
	let y = top - pad;
	if (vertical === 'middle') y = Math.round((height - canvas.height) / 2);
	else if (vertical === 'bottom') y = height - canvas.height - bottom + pad;

	return { canvas, x, y };
}

/** Part of the frame the teaser title may fill. The bands it leaves free hold the stamp and map. */
const INTRO_MAX_WIDTH = 0.88;
const INTRO_MAX_HEIGHT = 0.56;

/** Largest teaser font, relative to the frame's short edge, so a one-word title is not absurd. */
const INTRO_MAX_FONT = 0.26;
const INTRO_MIN_FONT_PX = 10;

/** Fewer, wider lines read better, so one is saved while the text keeps this share of its size. */
const INTRO_FEWER_LINES_SIZE = 0.8;

/** Scripts written without spaces, where a line may only be broken by looking the words up. */
const UNSPACED_SCRIPT =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

interface Chunk {
	text: string;
	/** Whether a space separates this chunk from the one before it on the same line. */
	spaced: boolean;
}

/** Splits a line into the pieces it may be wrapped between; words themselves are never broken. */
const wrapChunks = (line: string): Chunk[] => {
	const chunks: Chunk[] = [];
	for (const word of line.split(/\s+/).filter(Boolean)) {
		if (!UNSPACED_SCRIPT.test(word) || typeof Intl.Segmenter === 'undefined') {
			chunks.push({ text: word, spaced: true });
			continue;
		}
		let spaced = true;
		for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(word)) {
			// Punctuation stays with the word before it instead of starting a line of its own.
			if (!part.isWordLike && !spaced) chunks[chunks.length - 1].text += part.segment;
			else chunks.push({ text: part.segment, spaced });
			spaced = false;
		}
	}
	return chunks;
};

/** Fills lines greedily up to `maxWidth`, or returns null when a single word is wider than that. */
const wrapLines = (paragraphs: Chunk[][], maxWidth: number, measure: (text: string) => number): string[] | null => {
	const lines: string[] = [];
	for (const chunks of paragraphs) {
		let line = '';
		for (const chunk of chunks) {
			if (measure(chunk.text) > maxWidth) return null;
			const joined = line ? `${line}${chunk.spaced ? ' ' : ''}${chunk.text}` : chunk.text;
			if (measure(joined) <= maxWidth) {
				line = joined;
			} else {
				lines.push(line);
				line = chunk.text;
			}
		}
		if (line) lines.push(line);
	}
	return lines;
};

/**
 * The title of the intro teaser: as large as the frame allows, wrapped into balanced lines and
 * centred on the picture. Text, colour, shadow and style come from the settings; the size and
 * position chosen for the rest of the video deliberately do not apply here.
 */
export function renderIntroTitle(settings: TitleSettings, width: number, height: number): TitleOverlay | null {
	const style = styleOf(settings);
	const paragraphs = titleLines(settings, style).map(wrapChunks);
	const context = new OffscreenCanvas(8, 8).getContext('2d');
	if (paragraphs.length === 0 || !context) return null;

	/** Wraps at a font size, or returns null when the text does not fit the frame at that size. */
	const layout = (fontSize: number, maxLines: number): string[] | null => {
		context.font = fontOf(style, fontSize);
		const measure = (text: string) => context.measureText(text).width;
		// Outline, extrusion and caption box all make the text wider than its glyphs.
		const extra = fontSize * (style.stroke * 2 + (style.depth ? 0.09 : 0) + (style.box ? 0.9 : 0));
		const maxWidth = width * INTRO_MAX_WIDTH - extra;
		const lines = wrapLines(paragraphs, maxWidth, measure);
		if (!lines || lines.length > maxLines || lines.length * fontSize * style.lineHeight > height * INTRO_MAX_HEIGHT) return null;

		// Narrow the lines as far as they go without needing another one, which evens them out.
		let narrow = 0;
		let wide = maxWidth;
		let balanced = lines;
		while (wide - narrow > 1) {
			const middle = (narrow + wide) / 2;
			const attempt = wrapLines(paragraphs, middle, measure);
			if (attempt && attempt.length === lines.length) {
				balanced = attempt;
				wide = middle;
			} else {
				narrow = middle;
			}
		}
		return balanced;
	};

	/** The largest text that fits in at most `maxLines` lines. */
	const largest = (maxLines: number): { lines: string[]; fontSize: number } | null => {
		let fontSize = INTRO_MIN_FONT_PX;
		let lines = layout(fontSize, maxLines);
		if (!lines) return null;
		let tooLarge = Math.max(fontSize + 1, Math.round(Math.min(width, height) * INTRO_MAX_FONT) + 1);
		while (tooLarge - fontSize > 1) {
			const middle = Math.floor((fontSize + tooLarge) / 2);
			const attempt = layout(middle, maxLines);
			if (attempt) {
				fontSize = middle;
				lines = attempt;
			} else {
				tooLarge = middle;
			}
		}
		return { lines, fontSize };
	};

	let best = largest(Infinity) ?? { lines: titleLines(settings, style), fontSize: INTRO_MIN_FONT_PX };
	const smallest = best.fontSize * INTRO_FEWER_LINES_SIZE;
	while (best.lines.length > 1) {
		const fewer = largest(best.lines.length - 1);
		if (!fewer || fewer.fontSize < smallest) break;
		best = fewer;
	}

	const title = rasterizeTitle(settings, style, best.lines, best.fontSize, 'center');
	if (!title) return null;
	return {
		canvas: title.canvas,
		x: Math.round((width - title.canvas.width) / 2),
		y: Math.round(height / 2 - title.centerY),
	};
}
