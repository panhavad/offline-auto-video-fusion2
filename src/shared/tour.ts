/**
 * Guided tour: dims the page, cuts a spotlight around one element per step and explains it in a
 * card next to it. Keyboard: Left/Right to move, Escape to close.
 */
import { icon, type IconName } from './icons';

export interface TourStep {
	/** CSS selector of the element to highlight; omitted for a centred welcome card. */
	target?: string;
	icon: IconName;
	title: string;
	body: string;
}

interface TourOptions {
	/** Called once when the tour closes; `finished` is false when it was skipped. */
	onClose?: (finished: boolean) => void;
}

const SPOTLIGHT_PADDING = 6;
const CARD_GAP = 14;

export class Tour {
	private index = 0;
	private root: HTMLDivElement | null = null;
	private spotlight!: HTMLDivElement;
	private card!: HTMLDivElement;
	private previousFocus: Element | null = null;
	private readonly reposition = () => this.position();
	private readonly onKey = (event: KeyboardEvent) => this.handleKey(event);

	constructor(
		private readonly steps: TourStep[],
		private readonly options: TourOptions = {},
	) {}

	get isOpen(): boolean {
		return this.root !== null;
	}

	start(at = 0): void {
		if (this.root) this.teardown();
		this.previousFocus = document.activeElement;
		this.index = Math.min(Math.max(0, at), this.steps.length - 1);

		const root = document.createElement('div');
		root.className = 'tour-root';
		root.setAttribute('role', 'dialog');
		root.setAttribute('aria-modal', 'true');
		root.setAttribute('aria-labelledby', 'tour-title');
		root.setAttribute('aria-describedby', 'tour-body');

		this.spotlight = document.createElement('div');
		this.spotlight.className = 'tour-spotlight';
		this.card = document.createElement('div');
		this.card.className = 'tour-card';
		root.append(this.spotlight, this.card);
		document.body.append(root);
		this.root = root;

		window.addEventListener('resize', this.reposition);
		window.addEventListener('scroll', this.reposition, true);
		document.addEventListener('keydown', this.onKey, true);
		this.show();
	}

	close(finished = false): void {
		if (!this.root) return;
		this.teardown();
		if (this.previousFocus instanceof HTMLElement) this.previousFocus.focus();
		this.options.onClose?.(finished);
	}

	private teardown(): void {
		window.removeEventListener('resize', this.reposition);
		window.removeEventListener('scroll', this.reposition, true);
		document.removeEventListener('keydown', this.onKey, true);
		this.root?.remove();
		this.root = null;
	}

	private handleKey(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			this.close(false);
		} else if (event.key === 'ArrowRight') {
			event.preventDefault();
			this.go(1);
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			this.go(-1);
		} else if (event.key === 'Tab' && this.root) {
			// Keep focus inside the card while the tour is open.
			const focusable = Array.from(this.card.querySelectorAll<HTMLElement>('button'));
			if (focusable.length === 0) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		}
	}

	private go(offset: number): void {
		const next = this.index + offset;
		if (next < 0) return;
		if (next >= this.steps.length) {
			this.close(true);
			return;
		}
		this.index = next;
		this.show();
	}

	private targetOf(step: TourStep): HTMLElement | null {
		if (!step.target) return null;
		const element = document.querySelector<HTMLElement>(step.target);
		if (!element) return null;
		const rect = element.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0 ? element : null;
	}

	private show(): void {
		const step = this.steps[this.index];
		const last = this.index === this.steps.length - 1;

		const head = document.createElement('div');
		head.className = 'tour-head';
		const badge = document.createElement('span');
		badge.className = 'tour-icon';
		badge.append(icon(step.icon));
		const title = document.createElement('h3');
		title.id = 'tour-title';
		title.textContent = step.title;
		const count = document.createElement('span');
		count.className = 'tour-count';
		count.textContent = `${this.index + 1} / ${this.steps.length}`;
		head.append(badge, title, count);

		const body = document.createElement('p');
		body.id = 'tour-body';
		body.className = 'tour-body';
		body.textContent = step.body;

		const dots = document.createElement('div');
		dots.className = 'tour-dots';
		dots.setAttribute('aria-hidden', 'true');
		this.steps.forEach((_, position) => {
			const dot = document.createElement('span');
			if (position === this.index) dot.className = 'active';
			dots.append(dot);
		});

		const actions = document.createElement('div');
		actions.className = 'tour-actions';
		const skip = this.button('Skip tour', 'tour-skip', null, () => this.close(false));
		const back = this.button('Back', 'btn btn-white', 'chevron-left', () => this.go(-1));
		back.disabled = this.index === 0;
		const next = this.button(last ? 'Finish' : 'Next', 'btn btn-green', last ? 'check' : 'chevron-right', () => this.go(1), true);
		const spacer = document.createElement('span');
		spacer.className = 'tour-spacer';
		actions.append(skip, spacer, back, next);

		this.card.replaceChildren(head, body, dots, actions);

		const target = this.targetOf(step);
		if (target) {
			target.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
		}
		this.position();
		next.focus();
	}

	private button(text: string, className: string, iconName: IconName | null, onClick: () => void, iconAfter = false) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = className;
		const label = document.createElement('span');
		label.textContent = text;
		if (iconName) {
			if (iconAfter) button.append(label, icon(iconName));
			else button.append(icon(iconName), label);
		} else {
			button.append(label);
		}
		button.addEventListener('click', onClick);
		return button;
	}

	private position(): void {
		if (!this.root) return;
		const step = this.steps[this.index];
		const target = this.targetOf(step);
		const card = this.card;
		const viewportWidth = window.innerWidth;
		const viewportHeight = window.innerHeight;

		if (!target) {
			this.spotlight.classList.add('tour-spotlight-none');
			this.spotlight.style.cssText = '';
			card.classList.add('tour-card-center');
			card.style.left = '';
			card.style.top = '';
			return;
		}

		const rect = target.getBoundingClientRect();
		this.spotlight.classList.remove('tour-spotlight-none');
		const top = Math.max(4, rect.top - SPOTLIGHT_PADDING);
		const left = Math.max(4, rect.left - SPOTLIGHT_PADDING);
		const bottom = Math.min(viewportHeight - 4, rect.bottom + SPOTLIGHT_PADDING);
		const right = Math.min(viewportWidth - 4, rect.right + SPOTLIGHT_PADDING);
		Object.assign(this.spotlight.style, {
			top: `${top}px`,
			left: `${left}px`,
			width: `${Math.max(0, right - left)}px`,
			height: `${Math.max(0, bottom - top)}px`,
		});

		card.classList.remove('tour-card-center');
		const cardRect = card.getBoundingClientRect();
		const below = bottom + CARD_GAP;
		const above = top - CARD_GAP - cardRect.height;
		let cardTop: number;
		if (below + cardRect.height <= viewportHeight - 8) cardTop = below;
		else if (above >= 8) cardTop = above;
		else cardTop = Math.max(8, viewportHeight - cardRect.height - 8);
		const cardLeft = Math.min(Math.max(8, left), Math.max(8, viewportWidth - cardRect.width - 8));
		card.style.top = `${cardTop}px`;
		card.style.left = `${cardLeft}px`;
	}
}
