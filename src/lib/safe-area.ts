import type { HighlightFormat, MergeSettings } from '../types';

/**
 * Part of the frame that social apps cover with their own interface, as fractions of the frame
 * edge. Overlays placed inside the remaining area stay visible on TikTok, Reels and Shorts.
 */
export interface SafeArea {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

/** An area to keep clear, as fractions of the frame (independent of the rendering size). */
export interface FrameRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

const SAFE_AREAS: Record<HighlightFormat, SafeArea> = {
	// Vertical apps: status bar + "Following | For you" tabs on top, the like/comment/share column
	// on the right, and username, caption, music and the tab bar along the bottom.
	'9:16': { top: 0.14, right: 0.16, bottom: 0.24, left: 0.06 },
	// Landscape players: title bar on top and the progress bar + controls along the bottom.
	'16:9': { top: 0.07, right: 0.05, bottom: 0.13, left: 0.05 },
};

/** The safe area overlays respect, or null for a full merge, which is not made for an app feed. */
export const safeAreaFor = (settings: Pick<MergeSettings, 'outputMode' | 'highlightFormat'>): SafeArea | null =>
	settings.outputMode === 'highlight' ? SAFE_AREAS[settings.highlightFormat] : null;

interface OverlayPlacement {
	width: number;
	height: number;
	frameWidth: number;
	frameHeight: number;
	/** `top` or `bottom`, then `left`, `center` or `right`, e.g. `top-left`. */
	position: string;
	safeArea?: SafeArea | null;
	/** Areas to stay clear of, as fractions of the frame. */
	avoid?: (FrameRect | null)[];
}

/**
 * Puts an overlay at its edge of the frame, inside the safe area, and slides it up or down along
 * that edge until it covers none of the areas to avoid.
 */
export const placeOverlay = (overlay: OverlayPlacement): { x: number; y: number } => {
	const { width, height, frameWidth, frameHeight, position, safeArea } = overlay;
	const margin = Math.round(Math.min(frameWidth, frameHeight) * 0.035);
	const inset = (fraction: number | undefined, edge: number) =>
		safeArea && fraction !== undefined ? Math.max(margin, Math.round(edge * fraction)) : margin;
	const left = inset(safeArea?.left, frameWidth);
	const right = frameWidth - width - inset(safeArea?.right, frameWidth);
	// Centred on the picture like the title, and only moved aside where an app would cover it.
	const centered = Math.max(left, Math.min(right, Math.round((frameWidth - width) / 2)));
	const x = position.endsWith('right') ? right : position.endsWith('center') ? centered : left;

	const atBottom = position.startsWith('bottom');
	let y = atBottom ? frameHeight - height - inset(safeArea?.bottom, frameHeight) : inset(safeArea?.top, frameHeight);
	const gap = Math.round(margin * 0.4);
	const avoid = (overlay.avoid ?? []).filter((rect): rect is FrameRect => rect !== null);
	for (let pass = 0; pass < avoid.length + 1; pass++) {
		let moved = false;
		for (const rect of avoid) {
			const ax = rect.x * frameWidth;
			const ay = rect.y * frameHeight;
			const ar = ax + rect.width * frameWidth;
			const ab = ay + rect.height * frameHeight;
			if (!(x < ar && x + width > ax && y < ab && y + height > ay)) continue;
			y = atBottom ? ay - height - gap : ab + gap;
			moved = true;
		}
		if (!moved) break;
	}
	return { x, y: Math.round(Math.min(Math.max(0, y), frameHeight - height)) };
};

export const overlayRect = (
	overlay: { canvas: { width: number; height: number }; x: number; y: number } | null,
	frameWidth: number,
	frameHeight: number,
): FrameRect | null =>
	overlay
		? {
				x: overlay.x / frameWidth,
				y: overlay.y / frameHeight,
				width: overlay.canvas.width / frameWidth,
				height: overlay.canvas.height / frameHeight,
			}
		: null;
