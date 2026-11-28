/** DOM helpers for the shared icon set: build an SVG, or swap `<i data-icon="name">` placeholders. */
import { ICON_SET, isIconName, type IconName } from './icon-set';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const icon = (name: IconName, className = 'icon'): SVGSVGElement => {
	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('xmlns', SVG_NS);
	svg.setAttribute('width', '24');
	svg.setAttribute('height', '24');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');
	svg.setAttribute('class', className);
	svg.dataset.icon = name;
	for (const [tag, attrs] of ICON_SET[name]) {
		const child = document.createElementNS(SVG_NS, tag);
		for (const [key, value] of Object.entries(attrs)) {
			if (value !== undefined) child.setAttribute(key, String(value));
		}
		svg.append(child);
	}
	return svg;
};

/** Replaces every `<i data-icon="...">` below `root`, keeping its classes. */
export const hydrateIcons = (root: ParentNode = document): void => {
	for (const placeholder of root.querySelectorAll<HTMLElement>('i[data-icon]')) {
		const name = placeholder.dataset.icon ?? '';
		if (!isIconName(name)) {
			console.warn(`Unknown icon "${name}"`);
			continue;
		}
		const classes = ['icon', ...placeholder.classList].join(' ');
		placeholder.replaceWith(icon(name, classes));
	}
};

/** Sets a button or label to "icon + text" in one call (used where the text changes at runtime). */
export const setIconLabel = (element: HTMLElement, name: IconName, text: string, hideText = false): void => {
	const label = document.createElement('span');
	label.textContent = text;
	if (hideText) label.className = 'sr-only';
	element.replaceChildren(icon(name), label);
};

export type { IconName };
