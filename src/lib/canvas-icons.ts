/**
 * Draws icons from the shared set onto a 2D canvas (used for the burned-in info stamp). Every Lucide
 * icon is a 24x24 stroke drawing, so each element converts to one Path2D that is stroked.
 */
import { ICON_SET, type IconName } from '../shared/icon-set';

type DrawingContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const cache = new Map<IconName, Path2D[]>();

const num = (value: unknown): number => Number(value ?? 0) || 0;

const pointsOf = (value: unknown): number[] =>
	String(value ?? '')
		.trim()
		.split(/[\s,]+/)
		.map(Number)
		.filter((entry) => Number.isFinite(entry));

const toPath = (tag: string, attrs: Record<string, unknown>): Path2D | null => {
	switch (tag) {
		case 'path':
			return new Path2D(String(attrs.d ?? ''));
		case 'circle': {
			const path = new Path2D();
			path.arc(num(attrs.cx), num(attrs.cy), num(attrs.r), 0, Math.PI * 2);
			return path;
		}
		case 'ellipse': {
			const path = new Path2D();
			path.ellipse(num(attrs.cx), num(attrs.cy), num(attrs.rx), num(attrs.ry), 0, 0, Math.PI * 2);
			return path;
		}
		case 'rect': {
			const path = new Path2D();
			path.roundRect(num(attrs.x), num(attrs.y), num(attrs.width), num(attrs.height), num(attrs.rx ?? attrs.ry));
			return path;
		}
		case 'line': {
			const path = new Path2D();
			path.moveTo(num(attrs.x1), num(attrs.y1));
			path.lineTo(num(attrs.x2), num(attrs.y2));
			return path;
		}
		case 'polyline':
		case 'polygon': {
			const points = pointsOf(attrs.points);
			if (points.length < 4) return null;
			const path = new Path2D();
			path.moveTo(points[0], points[1]);
			for (let index = 2; index + 1 < points.length; index += 2) path.lineTo(points[index], points[index + 1]);
			if (tag === 'polygon') path.closePath();
			return path;
		}
		default:
			return null;
	}
};

const pathsFor = (name: IconName): Path2D[] => {
	let paths = cache.get(name);
	if (!paths) {
		paths = ICON_SET[name]
			.map(([tag, attrs]) => toPath(tag, attrs as Record<string, unknown>))
			.filter((path): path is Path2D => path !== null);
		cache.set(name, paths);
	}
	return paths;
};

/** Strokes `name` with its top-left corner at (x, y) and the given edge length in pixels. */
export const drawIcon = (context: DrawingContext, name: IconName, x: number, y: number, size: number, color: string): void => {
	context.save();
	context.translate(x, y);
	context.scale(size / 24, size / 24);
	context.lineWidth = 2;
	context.lineCap = 'round';
	context.lineJoin = 'round';
	context.strokeStyle = color;
	for (const path of pathsFor(name)) context.stroke(path);
	context.restore();
};
