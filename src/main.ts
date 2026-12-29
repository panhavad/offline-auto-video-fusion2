import { formatBytes, formatClock, formatDate, formatDuration, timestampSlug } from './lib/format';
import { APP_VERSION } from 'virtual:app-version';
import { formatFrameRate, resolveFrameRate } from './lib/framerate';
import { parseGpsFile } from './lib/gps';
import { FACE_BLUR_LABELS } from './lib/face-blur';
import { FACE_DETECTOR_FILES } from './lib/face-detector';
import { GpsMiniMap, type GpsOverlayInput } from './lib/gps-map';
import { formatOffset, isTimedTrack, planGpsMatches, sampleTrackAt } from './lib/gps-match';
import { ClockOverlay, type ClockInput } from './lib/clock-overlay';
import { createClock } from './lib/clock-time';
import { InfoStamp, formatCoordinates, formatWeather, describeWeather, stampEnabled, type InfoStampInput } from './lib/info-stamp';
import { lookupPlace, lookupWeather } from './lib/place-weather';
import { VOICE_REMOVAL_LABELS } from './lib/voice-removal';
import { describeHardware, detectHardware } from './lib/hardware';
import { TRANSITION_LABELS, segmentTransitions } from './lib/effects';
import { highlightResolution, planHighlight, type HighlightPlan } from './lib/highlight';
import { formatSize, isCropped, parseAspectRatio, resolveFitMode, resolveOutputSize } from './lib/resolution';
import { overlayRect, safeAreaFor, type FrameRect } from './lib/safe-area';
import {
	DEFAULT_SETTINGS,
	loadSettings,
	sanitizeHighlightClipSeconds,
	sanitizeHighlightMaxSeconds,
	sanitizeIntroClipSeconds,
	sanitizeIntroMaxSeconds,
	sanitizeClockSize,
	sanitizeTitleScale,
	saveSettings,
	type AppSettings,
} from './lib/settings';
import { STABILIZER_LABELS } from './lib/stabilizer';
import { TEXT_STYLE_LABELS, renderIntroTitle, renderTitleOverlay } from './lib/title-overlay';
import { CREATION_DATE_SOURCE_LABELS, type CreationDateSource } from './lib/video-date';
import { PreviewPlayer, formatPreviewTime, type PreviewSegment, type PreviewState } from './preview-player';
import { initShell } from './app/shell';
import { hydrateIcons, icon, setIconLabel, type IconName } from './shared/icons';
import { applyTheme as applyDocumentTheme } from './shared/theme';
import { versionLabel, versionTitle } from './shared/version';
import type {
	ClipSegment,
	ClipStampInfo,
	FitMode,
	GeoPoint,
	MergeItem,
	MergeProgress,
	MergeSettings,
	MergeTarget,
	GpsTrack,
	ProbeResult,
	SortDirection,
	SortKey,
	VoiceReport,
	WorkerInMessage,
	WorkerOutMessage,
} from './types';

const VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.qt', '.webm', '.mkv', '.mpg', '.mpeg', '.ts', '.m2ts', '.ogv'];
const PROBE_CONCURRENCY = 4;
/** Upper bound for the metadata worker pool, so scanning never starves the rest of the machine. */
const PROBE_POOL_LIMIT = 4;
/** Files this app produced (e.g. merged-20250904-101500.mp4) must not become inputs of the next run. */
const OUTPUT_NAME_PATTERN = /^(merged|highlight)-\d{8}-\d{6}\.mp4$/i;
const APP_NAME = 'Offline Auto Video Fusion';
/** Long edge of the live preview canvas; plenty for judging the look without taxing the page. */
const PLAYER_LONG_EDGE = 960;

type ClipStatus = 'pending' | 'probing' | 'ready' | 'unreadable' | 'encoding' | 'merged' | 'failed';

interface ClipEntry {
	id: string;
	name: string;
	path: string;
	file: File;
	size: number;
	lastModified: number;
	probe: ProbeResult | null;
	/** Object URL of the probe thumbnail; revoked when the entry list is replaced. */
	thumbnailUrl: string | null;
	status: ClipStatus;
	note: string;
	included: boolean;
	/** What voice removal did in the last render, or null when it was not used. */
	voice: VoiceReport | null;
}

const el = <T extends HTMLElement>(id: string): T => {
	const node = document.getElementById(id);
	if (!node) throw new Error(`Missing element #${id}`);
	return node as T;
};

hydrateIcons(document);

const ui = {
	themeToggle: el<HTMLButtonElement>('theme-toggle'),
	appVersion: el<HTMLSpanElement>('app-version'),
	appVersionText: el<HTMLSpanElement>('app-version-text'),
	startLabel: el<HTMLSpanElement>('start-label'),
	offlineBadge: el<HTMLSpanElement>('offline-badge'),
	supportBadge: el<HTMLSpanElement>('support-badge'),
	pickFolder: el<HTMLButtonElement>('pick-folder'),
	rescan: el<HTMLButtonElement>('rescan'),
	recursive: el<HTMLInputElement>('recursive'),
	folderInfo: el<HTMLParagraphElement>('folder-info'),
	fallbackWrap: el<HTMLDivElement>('fallback-wrap'),
	folderInput: el<HTMLInputElement>('folder-input'),
	orientation: el<HTMLSelectElement>('orientation'),
	keepRatio: el<HTMLInputElement>('keep-ratio'),
	keepRatioWrap: el<HTMLLabelElement>('keep-ratio-wrap'),
	maxClip: el<HTMLInputElement>('max-clip'),
	titleText: el<HTMLInputElement>('title-text'),
	titlePosition: el<HTMLSelectElement>('title-position'),
	titleColor: el<HTMLInputElement>('title-color'),
	titleColorHex: el<HTMLInputElement>('title-color-hex'),
	titleScale: el<HTMLInputElement>('title-scale'),
	titleStyle: el<HTMLSelectElement>('title-style'),
	resolution: el<HTMLSelectElement>('resolution'),
	aspectRatio: el<HTMLSelectElement>('aspect-ratio'),
	frameRate: el<HTMLSelectElement>('frame-rate'),
	acceleration: el<HTMLSelectElement>('acceleration'),
	stabilize: el<HTMLSelectElement>('stabilize'),
	faceBlur: el<HTMLSelectElement>('face-blur'),
	voiceRemoval: el<HTMLSelectElement>('voice-removal'),
	stampTime: el<HTMLInputElement>('stamp-time'),
	stampLocation: el<HTMLInputElement>('stamp-location'),
	stampWeather: el<HTMLInputElement>('stamp-weather'),
	stampAll: el<HTMLButtonElement>('stamp-all'),
	stampPosition: el<HTMLSelectElement>('stamp-position'),
	stampStatus: el<HTMLSpanElement>('stamp-status'),
	clockEnabled: el<HTMLInputElement>('clock-enabled'),
	clockOptions: el<HTMLDivElement>('clock-options'),
	clockPosition: el<HTMLSelectElement>('clock-position'),
	clockSize: el<HTMLInputElement>('clock-size'),
	clockDate: el<HTMLInputElement>('clock-date'),
	clockStatus: el<HTMLSpanElement>('clock-status'),
	gpsFile: el<HTMLInputElement>('gps-file'),
	gpsClear: el<HTMLButtonElement>('gps-clear'),
	gpsStatus: el<HTMLSpanElement>('gps-status'),
	gpsPosition: el<HTMLSelectElement>('gps-position'),
	gpsSize: el<HTMLInputElement>('gps-size'),
	gpsBackground: el<HTMLSelectElement>('gps-background'),
	gpsRotation: el<HTMLInputElement>('gps-rotation'),
	gpsRotationValue: el<HTMLOutputElement>('gps-rotation-value'),
	gpsOpacity: el<HTMLInputElement>('gps-opacity'),
	gpsOpacityValue: el<HTMLOutputElement>('gps-opacity-value'),
	gpsTolerance: el<HTMLSelectElement>('gps-tolerance'),
	gpsInfoList: el<HTMLDivElement>('gps-info-list'),
	gpsShowSpeed: el<HTMLInputElement>('gps-show-speed'),
	gpsShowAltitude: el<HTMLInputElement>('gps-show-altitude'),
	gpsShowDistance: el<HTMLInputElement>('gps-show-distance'),
	gpsShowCoordinates: el<HTMLInputElement>('gps-show-coordinates'),
	gpsShowDateTime: el<HTMLInputElement>('gps-show-date-time'),
	overlayPreviewBlock: el<HTMLDivElement>('overlay-preview-block'),
	overlayPreviewFullscreen: el<HTMLButtonElement>('overlay-preview-fullscreen'),
	overlayPreview: el<HTMLCanvasElement>('overlay-preview'),
	overlayPreviewLabel: el<HTMLSpanElement>('overlay-preview-label'),
	overlayPreviewNote: el<HTMLSpanElement>('overlay-preview-note'),
	modeMerge: el<HTMLInputElement>('mode-merge'),
	modeHighlight: el<HTMLInputElement>('mode-highlight'),
	highlightControls: el<HTMLDivElement>('highlight-controls'),
	formatVertical: el<HTMLInputElement>('format-vertical'),
	formatLandscape: el<HTMLInputElement>('format-landscape'),
	highlightSeconds: el<HTMLInputElement>('highlight-seconds'),
	highlightMax: el<HTMLInputElement>('highlight-max'),
	highlightPick: el<HTMLSelectElement>('highlight-pick'),
	highlightFraming: el<HTMLSelectElement>('highlight-framing'),
	transition: el<HTMLSelectElement>('transition'),
	highlightInfo: el<HTMLParagraphElement>('highlight-info'),
	mergeModeInfo: el<HTMLParagraphElement>('merge-mode-info'),
	introControls: el<HTMLDivElement>('intro-controls'),
	introEnabled: el<HTMLInputElement>('intro-enabled'),
	introOptions: el<HTMLDivElement>('intro-options'),
	introSeconds: el<HTMLInputElement>('intro-seconds'),
	introMax: el<HTMLInputElement>('intro-max'),
	introPick: el<HTMLSelectElement>('intro-pick'),
	introTransition: el<HTMLSelectElement>('intro-transition'),
	introInfo: el<HTMLParagraphElement>('intro-info'),
	playerBlock: el<HTMLDivElement>('player-block'),
	playerLabel: el<HTMLSpanElement>('player-label'),
	playerFullscreen: el<HTMLButtonElement>('player-fullscreen'),
	playerCanvas: el<HTMLCanvasElement>('player-canvas'),
	playerPrev: el<HTMLButtonElement>('player-prev'),
	playerPlay: el<HTMLButtonElement>('player-play'),
	playerNext: el<HTMLButtonElement>('player-next'),
	playerSeek: el<HTMLInputElement>('player-seek'),
	playerTime: el<HTMLSpanElement>('player-time'),
	playerMute: el<HTMLButtonElement>('player-mute'),
	playerNote: el<HTMLSpanElement>('player-note'),
	playerSafeWrap: el<HTMLLabelElement>('player-safe-wrap'),
	playerSafe: el<HTMLInputElement>('player-safe'),
	mergeHeading: el<HTMLSpanElement>('merge-heading'),
	clipCount: el<HTMLSpanElement>('clip-count'),
	sortKey: el<HTMLSelectElement>('sort-key'),
	sortDir: el<HTMLButtonElement>('sort-dir'),
	manualOrderHint: el<HTMLParagraphElement>('manual-order-hint'),
	clipTable: el<HTMLTableElement>('clip-table'),
	selectAll: el<HTMLButtonElement>('select-all'),
	selectNone: el<HTMLButtonElement>('select-none'),
	probeStatus: el<HTMLSpanElement>('probe-status'),
	clipRows: el<HTMLTableSectionElement>('clip-rows'),
	clipEmpty: el<HTMLParagraphElement>('clip-empty'),
	mergeSummary: el<HTMLParagraphElement>('merge-summary'),
	start: el<HTMLButtonElement>('start'),
	cancel: el<HTMLButtonElement>('cancel'),
	openOutput: el<HTMLAnchorElement>('open-output'),
	download: el<HTMLAnchorElement>('download'),
	progressWrap: el<HTMLDivElement>('progress-wrap'),
	progressBar: el<HTMLDivElement>('progress-bar'),
	progressPercent: el<HTMLSpanElement>('progress-percent'),
	progressCurrent: el<HTMLSpanElement>('progress-current'),
	progressEta: el<HTMLSpanElement>('progress-eta'),
	statElapsed: el<HTMLSpanElement>('stat-elapsed'),
	statEta: el<HTMLSpanElement>('stat-eta'),
	statEncoded: el<HTMLSpanElement>('stat-encoded'),
	statFps: el<HTMLSpanElement>('stat-fps'),
	statBytes: el<HTMLSpanElement>('stat-bytes'),
	statClip: el<HTMLSpanElement>('stat-clip'),
	log: el<HTMLDivElement>('log'),
};

ui.appVersionText.textContent = versionLabel();
ui.appVersion.title = versionTitle();
document.title = `${APP_NAME} v${APP_VERSION}`;

const settings: AppSettings = loadSettings();
let entries: ClipEntry[] = [];
let directoryHandle: FileSystemDirectoryHandle | null = null;
let directoryLabel = '';
let merging = false;
let starting = false;
let scanToken = 0;
let idCounter = 0;
let downloadUrl: string | null = null;
let gpsTrack: GpsTrack | null = null;
let gpsFileToken = 0;
/** Clip paths in the user's chosen order; keyed by path so the order survives a rescan. */
let manualOrder: string[] = [];
let draggedClipId: string | null = null;
const generatedOutputs = new Set<string>();

const isGeneratedOutput = (name: string): boolean => OUTPUT_NAME_PATTERN.test(name) || generatedOutputs.has(name);

const pendingProbes = new Map<string, { resolve: (result: ProbeResult) => void; worker: Worker }>();

const applyTheme = () => applyDocumentTheme(settings.theme, ui.themeToggle);

const createWorker = (): Worker => {
	const instance = new Worker(new URL('./worker/pipeline.worker.ts', import.meta.url), { type: 'module' });
	instance.addEventListener('message', handleWorkerMessage);
	instance.addEventListener('error', handleWorkerError);
	return instance;
};

/** The worker that performs the merge; it is also the first member of the probe pool. */
let worker: Worker = createWorker();

/**
 * Reading metadata is demuxing plus a frame decode per file, which is real per-file CPU work. One
 * worker can only do one file at a time, so folders are scanned across a small pool of threads.
 */
const probeWorkers: Worker[] = [];
let probeCursor = 0;

const growProbePool = (size: number) => {
	while (probeWorkers.length < size - 1) probeWorkers.push(createWorker());
};

const nextProbeWorker = (): Worker => {
	const pool = [worker, ...probeWorkers];
	const chosen = pool[probeCursor % pool.length];
	probeCursor++;
	return chosen;
};

const send = (message: WorkerInMessage) => worker.postMessage(message);

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

const addLog = (message: string, level: 'info' | 'warn' | 'error' | 'ok' = 'info') => {
	const line = document.createElement('div');
	line.className = level;
	const time = new Date().toLocaleTimeString();
	line.textContent = `[${time}] ${message}`;
	ui.log.append(line);
	ui.log.classList.add('has-entries');
	ui.log.scrollTop = ui.log.scrollHeight;
	while (ui.log.childElementCount > 300) ui.log.firstElementChild?.remove();
};

// ---------------------------------------------------------------------------
// Settings <-> form
// ---------------------------------------------------------------------------

const renderGpsInfoOrder = () => {
	for (const item of settings.gpsInfoOrder) {
		const row = ui.gpsInfoList.querySelector<HTMLElement>(`[data-gps-info="${item}"]`);
		if (row) ui.gpsInfoList.append(row);
	}
	const rows = [...ui.gpsInfoList.querySelectorAll<HTMLElement>('.gps-info-item')];
	rows.forEach((row, index) => {
		const up = row.querySelector<HTMLButtonElement>('[data-direction="up"]');
		const down = row.querySelector<HTMLButtonElement>('[data-direction="down"]');
		if (up) up.disabled = index === 0 || merging;
		if (down) down.disabled = index === rows.length - 1 || merging;
	});
};

interface TitleLook {
	position: AppSettings['titlePosition'];
	scale: number;
	style: AppSettings['textStyle'];
}

/** Title position, size and style of the given output mode; each mode keeps its own. */
const titleLookOf = (mode: AppSettings['outputMode']): TitleLook =>
	mode === 'highlight'
		? { position: settings.highlightTitlePosition, scale: settings.highlightTitleScale, style: settings.highlightTextStyle }
		: { position: settings.titlePosition, scale: settings.titleScale, style: settings.textStyle };

const storeTitleLook = (mode: AppSettings['outputMode'], look: TitleLook) => {
	if (mode === 'highlight') {
		settings.highlightTitlePosition = look.position;
		settings.highlightTitleScale = look.scale;
		settings.highlightTextStyle = look.style;
	} else {
		settings.titlePosition = look.position;
		settings.titleScale = look.scale;
		settings.textStyle = look.style;
	}
};

const showTitleLook = () => {
	const look = titleLookOf(settings.outputMode);
	ui.titlePosition.value = look.position;
	ui.titleScale.value = String(look.scale);
	ui.titleStyle.value = look.style;
};

const applySettingsToForm = () => {
	ui.orientation.value = settings.orientation;
	ui.keepRatio.checked = settings.keepOriginalRatio;
	ui.maxClip.value = String(settings.maxClipSeconds);
	ui.titleText.value = settings.title;
	ui.titleColor.value = settings.titleColor;
	ui.titleColorHex.value = settings.titleColor;
	showTitleLook();
	ui.modeMerge.checked = settings.outputMode === 'merge';
	ui.modeHighlight.checked = settings.outputMode === 'highlight';
	ui.formatVertical.checked = settings.highlightFormat === '9:16';
	ui.formatLandscape.checked = settings.highlightFormat === '16:9';
	ui.highlightSeconds.value = String(settings.highlightClipSeconds);
	ui.highlightMax.value = String(settings.highlightMaxSeconds);
	ui.highlightPick.value = settings.highlightPick;
	ui.highlightFraming.value = settings.highlightFraming;
	ui.transition.value = settings.transition;
	ui.introEnabled.checked = settings.introEnabled;
	ui.introSeconds.value = String(settings.introClipSeconds);
	ui.introMax.value = String(settings.introMaxSeconds);
	ui.introPick.value = settings.introPick;
	ui.introTransition.value = settings.introTransition;
	ui.resolution.value = settings.resolution;
	ui.aspectRatio.value = settings.aspectRatio;
	ui.frameRate.value = settings.frameRate === 'auto' ? 'auto' : String(settings.frameRate);
	ui.acceleration.value = settings.accelerationMode;
	ui.stabilize.value = settings.stabilize;
	ui.faceBlur.value = settings.faceBlur;
	ui.voiceRemoval.value = settings.voiceRemoval;
	ui.stampTime.checked = settings.stampShowTime;
	ui.stampLocation.checked = settings.stampShowLocation;
	ui.stampWeather.checked = settings.stampShowWeather;
	ui.stampPosition.value = settings.stampPosition;
	updateStampAllButton();
	ui.clockEnabled.checked = settings.clockEnabled;
	ui.clockPosition.value = settings.clockPosition;
	ui.clockSize.value = String(settings.clockSize);
	ui.clockDate.checked = settings.clockShowDate;
	ui.gpsPosition.value = settings.gpsMapPosition;
	ui.gpsSize.value = String(settings.gpsMapSize);
	ui.gpsBackground.value = settings.gpsMapBackground;
	ui.gpsRotation.value = String(settings.gpsMapRotation);
	ui.gpsRotationValue.value = `${settings.gpsMapRotation}°`;
	ui.gpsOpacity.value = String(settings.gpsMapOpacity);
	ui.gpsOpacityValue.value = `${settings.gpsMapOpacity}%`;
	ui.gpsTolerance.value = String(settings.gpsMatchTolerance);
	ui.gpsShowSpeed.checked = settings.gpsShowSpeed;
	ui.gpsShowAltitude.checked = settings.gpsShowAltitude;
	ui.gpsShowDistance.checked = settings.gpsShowDistance;
	ui.gpsShowCoordinates.checked = settings.gpsShowCoordinates;
	ui.gpsShowDateTime.checked = settings.gpsShowDateTime;
	renderGpsInfoOrder();
	ui.sortKey.value = settings.sortKey;
	ui.recursive.checked = settings.recursive;
	updateSortButton();
	applyModeState();
};

const readSettingsFromForm = () => {
	settings.orientation = ui.orientation.value as AppSettings['orientation'];
	settings.keepOriginalRatio = ui.keepRatio.checked;
	settings.maxClipSeconds = Math.max(0, Number(ui.maxClip.value) || 0);
	settings.title = ui.titleText.value;
	settings.titleColor = ui.titleColor.value.toUpperCase();
	// The title controls still show the look of the mode that was active until now, so they are
	// stored for that mode before a mode switch swaps in the other mode's look.
	const previousMode = settings.outputMode;
	storeTitleLook(previousMode, {
		position: ui.titlePosition.value as AppSettings['titlePosition'],
		scale: sanitizeTitleScale(ui.titleScale.value, titleLookOf(previousMode).scale),
		style: ui.titleStyle.value as AppSettings['textStyle'],
	});
	settings.outputMode = ui.modeHighlight.checked ? 'highlight' : 'merge';
	if (settings.outputMode !== previousMode) showTitleLook();
	settings.highlightFormat = ui.formatLandscape.checked ? '16:9' : '9:16';
	settings.highlightClipSeconds = sanitizeHighlightClipSeconds(ui.highlightSeconds.value);
	settings.highlightMaxSeconds = sanitizeHighlightMaxSeconds(ui.highlightMax.value);
	settings.highlightPick = ui.highlightPick.value as AppSettings['highlightPick'];
	settings.highlightFraming = ui.highlightFraming.value as AppSettings['highlightFraming'];
	settings.transition = ui.transition.value as AppSettings['transition'];
	settings.introEnabled = ui.introEnabled.checked;
	settings.introClipSeconds = sanitizeIntroClipSeconds(ui.introSeconds.value);
	settings.introMaxSeconds = sanitizeIntroMaxSeconds(ui.introMax.value);
	settings.introPick = ui.introPick.value as AppSettings['introPick'];
	settings.introTransition = ui.introTransition.value as AppSettings['introTransition'];
	settings.resolution = ui.resolution.value as AppSettings['resolution'];
	settings.aspectRatio = ui.aspectRatio.value as AppSettings['aspectRatio'];
	settings.frameRate =
		ui.frameRate.value === 'auto' ? 'auto' : Number(ui.frameRate.value) || DEFAULT_SETTINGS.frameRate;
	settings.accelerationMode = ui.acceleration.value as AppSettings['accelerationMode'];
	settings.stabilize = ui.stabilize.value as AppSettings['stabilize'];
	settings.faceBlur = ui.faceBlur.value as AppSettings['faceBlur'];
	settings.voiceRemoval = ui.voiceRemoval.value as AppSettings['voiceRemoval'];
	settings.stampShowTime = ui.stampTime.checked;
	settings.stampShowLocation = ui.stampLocation.checked;
	settings.stampShowWeather = ui.stampWeather.checked;
	settings.stampPosition = ui.stampPosition.value as AppSettings['stampPosition'];
	updateStampAllButton();
	settings.clockEnabled = ui.clockEnabled.checked;
	settings.clockPosition = ui.clockPosition.value as AppSettings['clockPosition'];
	settings.clockSize = sanitizeClockSize(ui.clockSize.value || DEFAULT_SETTINGS.clockSize);
	settings.clockShowDate = ui.clockDate.checked;
	settings.gpsMapPosition = ui.gpsPosition.value as AppSettings['gpsMapPosition'];
	settings.gpsMapSize = Math.min(50, Math.max(15, Number(ui.gpsSize.value) || DEFAULT_SETTINGS.gpsMapSize));
	settings.gpsMapBackground = ui.gpsBackground.value as AppSettings['gpsMapBackground'];
	settings.gpsMapRotation = ((Math.round(Number(ui.gpsRotation.value)) % 360) + 360) % 360;
	ui.gpsRotationValue.value = `${settings.gpsMapRotation}°`;
	settings.gpsMapOpacity = Math.min(100, Math.max(10, Math.round(Number(ui.gpsOpacity.value)) || DEFAULT_SETTINGS.gpsMapOpacity));
	ui.gpsOpacityValue.value = `${settings.gpsMapOpacity}%`;
	settings.gpsMatchTolerance = Math.max(0, Number(ui.gpsTolerance.value));
	if (!Number.isFinite(settings.gpsMatchTolerance)) settings.gpsMatchTolerance = DEFAULT_SETTINGS.gpsMatchTolerance;
	settings.gpsShowSpeed = ui.gpsShowSpeed.checked;
	settings.gpsShowAltitude = ui.gpsShowAltitude.checked;
	settings.gpsShowDistance = ui.gpsShowDistance.checked;
	settings.gpsShowCoordinates = ui.gpsShowCoordinates.checked;
	settings.gpsShowDateTime = ui.gpsShowDateTime.checked;
	settings.sortKey = ui.sortKey.value as SortKey;
	settings.recursive = ui.recursive.checked;
	saveSettings(settings);
};

const updateSortButton = () => {
	const manual = settings.sortKey === 'manual';
	setIconLabel(
		ui.sortDir,
		settings.sortDirection === 'asc' ? 'arrow-up-narrow-wide' : 'arrow-down-wide-narrow',
		settings.sortDirection === 'asc' ? 'Ascending' : 'Descending',
	);
	ui.sortDir.disabled = merging || manual;
	ui.sortDir.title = manual ? 'Not used with manual order' : 'Toggle sort direction';
	ui.manualOrderHint.classList.toggle('hidden', !manual);
	ui.clipTable.classList.toggle('manual-order', manual);
};

const isHighlight = (): boolean => settings.outputMode === 'highlight';

/** Disables the controls that a highlight reel replaces, and relabels the render step. */
const applyModeState = () => {
	const highlight = isHighlight();
	ui.highlightControls.classList.toggle('hidden', !highlight);
	ui.mergeModeInfo.classList.toggle('hidden', highlight);
	// The intro teaser belongs to a full merge; a highlight reel already is all teaser.
	ui.introControls.classList.toggle('hidden', highlight);
	ui.introOptions.classList.toggle('hidden', !settings.introEnabled);
	// App safe zones only matter for a reel that is posted to a social feed.
	ui.playerSafeWrap.classList.toggle('hidden', !highlight);
	ui.keepRatioWrap.classList.toggle('hidden', highlight || settings.orientation !== 'any');
	const replaced: [HTMLInputElement | HTMLSelectElement, string][] = [
		[ui.orientation, 'A highlight reel uses clips of every orientation'],
		[ui.maxClip, 'A highlight reel takes "Seconds per clip" from each clip instead'],
		[ui.aspectRatio, 'A highlight reel uses its own 9:16 or 16:9 format'],
	];
	for (const [control, reason] of replaced) {
		control.disabled = merging || highlight;
		control.title = highlight ? reason : '';
	}
	ui.startLabel.textContent = highlight ? 'Create highlight' : 'Start merge';
	ui.mergeHeading.textContent = highlight ? 'Render highlight' : 'Merge';
};

const mergeSettings = (): MergeSettings => {
	const highlight = isHighlight();
	const first = highlight ? sortedEntries().find(isEligible)?.probe : null;
	const look = titleLookOf(settings.outputMode);
	return {
		orientation: highlight ? 'any' : settings.orientation,
		// Only offered together with "Any orientation"; a highlight frames clips its own way.
		keepOriginalRatio: !highlight && settings.orientation === 'any' && settings.keepOriginalRatio,
		maxClipSeconds: settings.maxClipSeconds,
		title: settings.title.replace(/\\n/g, '\n'),
		titlePosition: look.position,
		titleColor: settings.titleColor,
		titleScale: look.scale,
		titleShadow: settings.titleShadow,
		textStyle: look.style,
		fit: settings.fit,
		resolution: highlight
			? highlightResolution(settings.resolution, first?.width ?? 0, first?.height ?? 0)
			: settings.resolution,
		aspectRatio: highlight ? settings.highlightFormat : settings.aspectRatio,
		quality: settings.quality,
		frameRate: settings.frameRate,
		stabilize: settings.stabilize,
		faceBlur: settings.faceBlur,
		voiceRemoval: settings.voiceRemoval,
		stampShowTime: settings.stampShowTime,
		stampShowLocation: settings.stampShowLocation,
		stampShowWeather: settings.stampShowWeather,
		stampPosition: settings.stampPosition,
		clockEnabled: settings.clockEnabled,
		clockPosition: settings.clockPosition,
		clockSize: settings.clockSize,
		clockShowDate: settings.clockShowDate,
		includeAudio: settings.includeAudio,
		preferHardware: settings.preferHardware,
		accelerationMode: settings.accelerationMode,
		gpsMapPosition: settings.gpsMapPosition,
		gpsMapSize: settings.gpsMapSize,
		gpsMapBackground: settings.gpsMapBackground,
		gpsMapRotation: settings.gpsMapRotation,
		gpsMapOpacity: settings.gpsMapOpacity,
		gpsInfoOrder: settings.gpsInfoOrder,
		gpsMatchTolerance: settings.gpsMatchTolerance,
		gpsShowSpeed: settings.gpsShowSpeed,
		gpsShowAltitude: settings.gpsShowAltitude,
		gpsShowDistance: settings.gpsShowDistance,
		gpsShowCoordinates: settings.gpsShowCoordinates,
		gpsShowDateTime: settings.gpsShowDateTime,
		outputMode: settings.outputMode,
		highlightFormat: settings.highlightFormat,
		highlightClipSeconds: settings.highlightClipSeconds,
		highlightMaxSeconds: settings.highlightMaxSeconds,
		highlightPick: settings.highlightPick,
		highlightFraming: settings.highlightFraming,
		transition: settings.transition,
		introEnabled: !highlight && settings.introEnabled,
		introClipSeconds: settings.introClipSeconds,
		introMaxSeconds: settings.introMaxSeconds,
		introPick: settings.introPick,
		introTransition: settings.introTransition,
	};
};

/** Fit used for clips whose shape differs from the output frame, exactly as the worker picks it. */
const outputFit = (merge: MergeSettings): FitMode =>
	merge.outputMode === 'highlight'
		? merge.highlightFraming === 'blur' ? 'contain' : 'cover'
		: resolveFitMode(merge.resolution, merge.aspectRatio, merge.fit, merge.keepOriginalRatio);

// ---------------------------------------------------------------------------
// Clip helpers
// ---------------------------------------------------------------------------

const isVideoFile = (file: File): boolean => {
	if (isGeneratedOutput(file.name)) return false;
	if (file.type.startsWith('video/')) return true;
	const lower = file.name.toLowerCase();
	return VIDEO_EXTENSIONS.some((extension) => lower.endsWith(extension));
};

const createdAtOf = (entry: ClipEntry): number => entry.probe?.createdAt ?? entry.lastModified;

const createdAtSourceOf = (entry: ClipEntry): CreationDateSource =>
	entry.probe?.createdAt ? entry.probe.createdAtSource ?? 'metadata' : 'modified';

const utcOffsetOf = (entry: ClipEntry): number | null =>
	entry.probe?.createdAt ? entry.probe.createdAtUtcOffset : null;

const plannedSeconds = (entry: ClipEntry): number => {
	const duration = entry.probe?.duration ?? 0;
	const limit = settings.maxClipSeconds > 0 ? settings.maxClipSeconds : Infinity;
	return Math.min(duration, limit);
};

const orientationMatches = (entry: ClipEntry): boolean => {
	if (!entry.probe?.ok) return false;
	// A highlight reframes every clip into its own format, so it takes all orientations.
	if (settings.orientation === 'any' || isHighlight()) return true;
	return entry.probe.orientation === settings.orientation;
};

const isEligible = (entry: ClipEntry): boolean =>
	entry.included && Boolean(entry.probe?.ok) && orientationMatches(entry);

interface PlannedClip {
	entry: ClipEntry;
	/** Unique within the plan: the intro teaser shows a clip that appears again in full later. */
	key: string;
	/** Part of the intro teaser of a full merge. */
	intro: boolean;
	/** Highlight segment, or null when the clip is used from its start (merge mode). */
	segment: ClipSegment | null;
	seconds: number;
}

/** A teaser needs at least two clips to show "everything that is coming". */
const introApplies = (eligible: ClipEntry[]): boolean => !isHighlight() && settings.introEnabled && eligible.length >= 2;

/**
 * What the output will consist of. Summary, preview and render all use this, so the preview
 * always shows exactly what will be encoded.
 */
const planOutput = (
	eligible: ClipEntry[],
): { clips: PlannedClip[]; highlight: HighlightPlan | null; intro: HighlightPlan | null } => {
	if (!isHighlight()) {
		const full = eligible.map((entry) => ({ entry, key: entry.id, intro: false, segment: null, seconds: plannedSeconds(entry) }));
		if (!introApplies(eligible)) return { clips: full, highlight: null, intro: null };
		// The teaser takes its moment from the part of each clip that the full merge uses.
		const intro = planHighlight(
			full.map((clip) => clip.seconds),
			settings.introClipSeconds,
			settings.introMaxSeconds,
			settings.introPick,
		);
		const teaser = full
			.map((clip, index) => ({
				entry: clip.entry,
				key: `${clip.entry.id}#intro`,
				intro: true,
				segment: intro.segments[index],
				seconds: intro.segments[index].seconds,
			}))
			.filter((clip) => clip.seconds > 0.01);
		return { clips: [...teaser, ...full], highlight: null, intro };
	}
	const plan = planHighlight(
		eligible.map((entry) => entry.probe?.duration ?? 0),
		settings.highlightClipSeconds,
		settings.highlightMaxSeconds,
		settings.highlightPick,
	);
	const clips = eligible
		.map((entry, index) => ({
			entry,
			key: entry.id,
			intro: false,
			segment: plan.segments[index],
			seconds: plan.segments[index].seconds,
		}))
		// A clip whose length could not be read has nothing to contribute.
		.filter((clip) => clip.seconds > 0.01);
	return { clips, highlight: plan, intro: null };
};

/** Mini-map input per clip, matched to the GPS track the same way the worker does it. */
const gpsInputsFor = (clips: PlannedClip[], avoid: FrameRect | null): Map<string, GpsOverlayInput> => {
	const inputs = new Map<string, GpsOverlayInput>();
	if (!gpsTrack) return inputs;
	const safeArea = safeAreaFor(settings);
	const plan = isTimedTrack(gpsTrack.points)
		? planGpsMatches(
				gpsTrack.points,
				// Teaser segments reuse the match of their full clip.
				clips.filter((clip) => !clip.intro).map((clip) => ({
					id: clip.entry.id,
					recordedAt: createdAtOf(clip.entry),
					durationMs: clip.seconds * 1000,
					location: clip.entry.probe?.location ?? null,
				})),
				settings.gpsMatchTolerance,
			)
		: null;
	for (const clip of clips) {
		const offsetMs = (clip.segment?.start ?? 0) * 1000;
		const recordedAt = createdAtOf(clip.entry);
		const match = plan?.matches.get(clip.entry.id);
		const trackStart = match?.trackStartTime ?? recordedAt;
		inputs.set(clip.key, {
			points: gpsTrack.points,
			clipStartTime: recordedAt + offsetMs,
			utcOffsetMinutes: utcOffsetOf(clip.entry),
			trackStartTime: trackStart === null ? null : trackStart + offsetMs,
			matchToleranceMs: match?.toleranceMs ?? settings.gpsMatchTolerance * 60_000,
			clipDuration: clip.seconds,
			position: settings.gpsMapPosition,
			size: settings.gpsMapSize,
			background: settings.gpsMapBackground,
			opacity: settings.gpsMapOpacity,
			rotation: settings.gpsMapRotation,
			informationOrder: settings.gpsInfoOrder,
			showSpeed: settings.gpsShowSpeed,
			showAltitude: settings.gpsShowAltitude,
			showDistance: settings.gpsShowDistance,
			showCoordinates: settings.gpsShowCoordinates,
			showDateTime: settings.gpsShowDateTime,
			safeArea,
			avoid,
		});
	}
	return inputs;
};

// ---------------------------------------------------------------------------
// Time / location / weather stamp
// ---------------------------------------------------------------------------

const updateStampAllButton = () => {
	const all = settings.stampShowTime && settings.stampShowLocation && settings.stampShowWeather;
	setIconLabel(ui.stampAll, all ? 'square' : 'list-checks', all ? 'Hide all' : 'Show all');
};

/** Where a clip was filmed: the camera's own location tag, else its matched position on the GPS track. */
const clipLocations = (clips: PlannedClip[]): Map<string, GeoPoint | null> => {
	const locations = new Map<string, GeoPoint | null>();
	const track = gpsTrack;
	const plan = track && isTimedTrack(track.points)
		? planGpsMatches(
				track.points,
				clips.map((clip) => ({
					id: clip.entry.id,
					recordedAt: createdAtOf(clip.entry),
					durationMs: clip.seconds * 1000,
					location: clip.entry.probe?.location ?? null,
				})),
				settings.gpsMatchTolerance,
			)
		: null;
	for (const clip of clips) {
		const tagged = clip.entry.probe?.location;
		if (tagged) {
			locations.set(clip.entry.id, { latitude: tagged.latitude, longitude: tagged.longitude });
			continue;
		}
		const match = plan?.matches.get(clip.entry.id);
		const sample = track && match && match.method !== 'none' && match.trackStartTime !== null
			? sampleTrackAt(track.points, match.trackStartTime + (clip.segment?.start ?? 0) * 1000, match.toleranceMs)
			: null;
		locations.set(clip.entry.id, sample ? { latitude: sample.latitude, longitude: sample.longitude } : null);
	}
	return locations;
};

interface StampLookup {
	key: string;
	info: ClipStampInfo;
	done: Promise<void>;
	pending: boolean;
}

/** Resolved stamp contents per clip id; the key says which inputs (place, hour, toggles) they belong to. */
const stampLookups = new Map<string, StampLookup>();
let stampRefreshTimer = 0;

const stampKeyOf = (location: GeoPoint | null, time: number | null): string =>
	[
		location ? `${location.latitude.toFixed(4)},${location.longitude.toFixed(4)}` : 'nowhere',
		time === null ? 'untimed' : Math.round(time / 60_000),
		settings.stampShowLocation ? 'L' : '',
		settings.stampShowWeather || settings.stampShowTime ? 'W' : '',
	].join('|');

/** Starts (or reuses) the lookups for every clip in the output; returns once all have settled. */
const refreshStampInfo = (planned: PlannedClip[]): Promise<void> => {
	// Teaser segments show the same clip as its full entry, so each clip is looked up once.
	const clips = planned.filter((clip) => !clip.intro);
	if (!stampEnabled(settings) || clips.length === 0) {
		updateStampStatus(clips);
		return Promise.resolve();
	}
	const locations = clipLocations(clips);
	const waits: Promise<void>[] = [];
	for (const clip of clips) {
		const id = clip.entry.id;
		const location = locations.get(id) ?? null;
		const time = clip.entry.probe ? createdAtOf(clip.entry) + (clip.segment?.start ?? 0) * 1000 : null;
		const key = stampKeyOf(location, time);
		const existing = stampLookups.get(id);
		if (existing?.key === key) {
			waits.push(existing.done);
			continue;
		}
		const lookup: StampLookup = {
			key,
			info: { timeZone: null, placeName: null, location, weather: null },
			pending: true,
			done: Promise.resolve(),
		};
		lookup.done = (async () => {
			if (location) {
				const [placeName, weather] = await Promise.all([
					settings.stampShowLocation ? lookupPlace(location) : Promise.resolve(null),
					(settings.stampShowWeather || settings.stampShowTime) && time !== null
						? lookupWeather(location, time)
						: Promise.resolve(null),
				]);
				lookup.info = { timeZone: weather?.timeZone ?? null, placeName, location, weather: weather?.weather ?? null };
			}
			lookup.pending = false;
			// A newer lookup may have replaced this one while it was running.
			if (stampLookups.get(id) !== lookup) return;
			updateStampStatus(clips);
			schedulePlayerUpdate();
			scheduleStampRender();
		})();
		stampLookups.set(id, lookup);
		waits.push(lookup.done);
	}
	updateStampStatus(clips);
	return Promise.all(waits).then(() => undefined);
};

let stampRenderTimer = 0;
/** Lookups finish one by one; the clip list is redrawn once they pause instead of per result. */
const scheduleStampRender = () => {
	clearTimeout(stampRenderTimer);
	stampRenderTimer = window.setTimeout(() => {
		if (!merging) render();
	}, 300);
};

const scheduleStampRefresh = () => {
	clearTimeout(stampRefreshTimer);
	stampRefreshTimer = window.setTimeout(() => {
		void refreshStampInfo(planOutput(sortedEntries().filter(isEligible)).clips);
	}, 250);
};

const updateStampStatus = (clips: PlannedClip[]) => {
	if (!stampEnabled(settings)) {
		ui.stampStatus.textContent =
			'Recording time ticks with the video in the local time of the place. Location comes from the camera or the GPS file.';
		return;
	}
	if (clips.length === 0) {
		ui.stampStatus.textContent = 'Choose a folder: each clip gets its own time, place and weather.';
		return;
	}
	const lookups = clips.map((clip) => stampLookups.get(clip.entry.id)).filter((lookup): lookup is StampLookup => Boolean(lookup));
	const pending = lookups.filter((lookup) => lookup.pending).length;
	const located = lookups.filter((lookup) => lookup.info.location).length;
	const places = lookups.filter((lookup) => lookup.info.placeName).length;
	const weather = lookups.filter((lookup) => lookup.info.weather).length;
	const parts: string[] = [];
	if (pending > 0) parts.push(`Looking up ${lookups.length - pending}/${lookups.length}…`);
	if (settings.stampShowLocation || settings.stampShowWeather) {
		parts.push(`${located}/${clips.length} clips have a location`);
	}
	if (settings.stampShowLocation && located > 0) parts.push(`${places} place name${places === 1 ? '' : 's'}`);
	if (settings.stampShowWeather && located > 0) parts.push(`${weather} weather reading${weather === 1 ? '' : 's'}`);
	const missing = clips.length - located;
	ui.stampStatus.textContent =
		parts.join(' · ') +
		(missing > 0 && (settings.stampShowLocation || settings.stampShowWeather)
			? `. ${missing === clips.length ? 'No clip has' : `${missing} clip${missing === 1 ? ' has' : 's have'}`} no location tag` +
				`${gpsTrack ? ' and no matching GPS position' : ' - add a GPS file to place them'}.`
			: '.');
};

/** Stamp drawing input for a clip, from whatever has been looked up so far. */
const stampInputFor = (clip: PlannedClip, avoid: FrameRect | null): InfoStampInput | null => {
	if (!stampEnabled(settings)) return null;
	return {
		showTime: settings.stampShowTime,
		showLocation: settings.stampShowLocation,
		showWeather: settings.stampShowWeather,
		position: settings.stampPosition,
		startTime: clip.entry.probe ? createdAtOf(clip.entry) + (clip.segment?.start ?? 0) * 1000 : null,
		utcOffsetMinutes: utcOffsetOf(clip.entry),
		info: stampLookups.get(clip.entry.id)?.info ?? null,
		safeArea: safeAreaFor(settings),
		avoid: [avoid],
	};
};

/** Clock drawing input for a clip: its own recording time, moved along with a teaser or highlight cut. */
const clockInputFor = (clip: PlannedClip, avoid: FrameRect | null): ClockInput | null => {
	if (!settings.clockEnabled || !clip.entry.probe) return null;
	return {
		startTime: createdAtOf(clip.entry) + (clip.segment?.start ?? 0) * 1000,
		utcOffsetMinutes: utcOffsetOf(clip.entry),
		timeZone: stampLookups.get(clip.entry.id)?.info.timeZone ?? null,
		position: settings.clockPosition,
		size: settings.clockSize,
		showDate: settings.clockShowDate,
		safeArea: safeAreaFor(settings),
		avoid: [avoid],
	};
};

/** Says what the clock starts at and where that time was read from, and flags clips that carry none. */
const updateClockStatus = () => {
	ui.clockOptions.classList.toggle('hidden', !settings.clockEnabled);
	const clips = planOutput(sortedEntries().filter(isEligible)).clips.filter((clip) => !clip.intro);
	const first = clips[0];
	const input = first ? clockInputFor(first, null) : null;
	if (!first || !input) {
		ui.clockStatus.textContent = settings.clockEnabled
			? 'Choose a folder: the clock of each clip starts at the time it was recorded.'
			: 'Starts at the recording time stored in each video and counts up while it plays.';
		return;
	}
	const { time, date } = createClock(input.startTime, input)(0);
	const undated = clips.filter((clip) => createdAtSourceOf(clip.entry) === 'modified').length;
	ui.clockStatus.textContent =
		`First clip starts at ${time}, ${date} (from the ${CREATION_DATE_SOURCE_LABELS[createdAtSourceOf(first.entry)]}).` +
		(undated > 0
			? ` ${undated} of ${clips.length} clip${clips.length === 1 ? '' : 's'} store${undated === 1 ? 's' : ''} no recording time, ` +
				'so the file\'s modified time is used there and can be off.'
			: '');
};

interface StampSummaryPart {
	icon: IconName;
	text: string;
}

/** Summary of a clip's stamp for the clip list, e.g. [map-pin] Shibuya, Tokyo · [cloud-sun] 18°C. */
const stampSummaryOf = (entry: ClipEntry): StampSummaryPart[] | null => {
	if (!stampEnabled(settings) || !isEligible(entry)) return null;
	const lookup = stampLookups.get(entry.id);
	if (!lookup) return null;
	if (lookup.pending) return [{ icon: 'loader', text: 'Looking up place & weather…' }];
	const parts: StampSummaryPart[] = [];
	const { info } = lookup;
	if (settings.stampShowLocation || settings.stampShowWeather) {
		if (!info.location) parts.push({ icon: 'map-pin', text: 'No location' });
		else if (settings.stampShowLocation) parts.push({ icon: 'map-pin', text: info.placeName ?? formatCoordinates(info.location) });
	}
	if (settings.stampShowWeather && info.location) {
		parts.push(
			info.weather
				? { icon: describeWeather(info.weather).icon, text: formatWeather(info.weather) }
				: { icon: 'cloud', text: 'No weather data' },
		);
	}
	if (settings.stampShowTime && info.timeZone) parts.push({ icon: 'clock', text: info.timeZone });
	return parts.length > 0 ? parts : null;
};

const comparePaths = (a: ClipEntry, b: ClipEntry): number =>
	a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });

const sortedEntries = (): ClipEntry[] => {
	if (settings.sortKey === 'manual') {
		// Clips not placed yet (new files after a rescan) go to the end, by name.
		const rank = new Map(manualOrder.map((path, index) => [path, index]));
		return [...entries].sort((a, b) => {
			const result = (rank.get(a.path) ?? Infinity) - (rank.get(b.path) ?? Infinity);
			return Number.isNaN(result) || result === 0 ? comparePaths(a, b) : result;
		});
	}
	const direction = settings.sortDirection === 'asc' ? 1 : -1;
	return [...entries].sort((a, b) => {
		let result = 0;
		if (settings.sortKey === 'name') {
			result = comparePaths(a, b);
		} else if (settings.sortKey === 'modified') {
			result = a.lastModified - b.lastModified;
		} else {
			result = createdAtOf(a) - createdAtOf(b);
		}
		if (result === 0) result = a.path.localeCompare(b.path, undefined, { numeric: true });
		return result * direction;
	});
};

/** Moves a clip to `targetIndex` of the listed order, switching to manual order if needed. */
const moveClip = (id: string, targetIndex: number) => {
	const list = sortedEntries();
	const from = list.findIndex((entry) => entry.id === id);
	if (from < 0) return;
	const to = Math.max(0, Math.min(list.length - 1, targetIndex));
	if (from === to) return;
	const [moved] = list.splice(from, 1);
	list.splice(to, 0, moved);
	manualOrder = list.map((entry) => entry.path);
	if (settings.sortKey !== 'manual') {
		settings.sortKey = 'manual';
		ui.sortKey.value = 'manual';
		saveSettings(settings);
		updateSortButton();
	}
	render();
};

const clearDropMarkers = () => {
	for (const row of ui.clipRows.querySelectorAll('.drop-before, .drop-after, .dragging')) {
		row.classList.remove('drop-before', 'drop-after', 'dragging');
	}
};

const previewGpsInput = (
	position = settings.gpsMapPosition,
	size = settings.gpsMapSize,
	avoid: FrameRect | null = null,
): GpsOverlayInput | null => {
	if (!gpsTrack) return null;
	const firstTime = gpsTrack.points[0].timestamp;
	const lastTime = gpsTrack.points[gpsTrack.points.length - 1].timestamp;
	const duration = firstTime !== null && lastTime !== null
		? Math.max(1, (lastTime - firstTime) / 1000)
		: 10;
	return {
		points: gpsTrack.points,
		clipStartTime: firstTime,
		utcOffsetMinutes: null,
		trackStartTime: firstTime,
		matchToleranceMs: settings.gpsMatchTolerance * 60_000,
		clipDuration: duration,
		position,
		size,
		background: settings.gpsMapBackground,
		opacity: settings.gpsMapOpacity,
		rotation: settings.gpsMapRotation,
		informationOrder: settings.gpsInfoOrder,
		showSpeed: settings.gpsShowSpeed,
		showAltitude: settings.gpsShowAltitude,
		showDistance: settings.gpsShowDistance,
		showCoordinates: settings.gpsShowCoordinates,
		showDateTime: settings.gpsShowDateTime,
		safeArea: safeAreaFor(settings),
		avoid,
	};
};

/** Summary fragment such as "GPS mini map (1,204 points · 6/7 clips matched, clock +9 h)". */
const describeGpsMatches = (eligible: ClipEntry[], track: GpsTrack): string => {
	const points = `${track.points.length.toLocaleString()} points`;
	if (!isTimedTrack(track.points) || eligible.some((entry) => !entry.probe)) return `GPS mini map (${points})`;
	const plan = planGpsMatches(
		track.points,
		eligible.map((entry) => ({
			id: entry.id,
			recordedAt: createdAtOf(entry),
			durationMs: plannedSeconds(entry) * 1000,
			location: entry.probe?.location ?? null,
		})),
		settings.gpsMatchTolerance,
	);
	const offset = plan.clockOffsetMs !== 0 ? `, clock ${formatOffset(plan.clockOffsetMs)}` : '';
	return `GPS mini map (${points} · ${plan.matchedCount}/${eligible.length} clips matched${offset})`;
};

const drawPreviewBackground = (canvas: HTMLCanvasElement, label: string): CanvasRenderingContext2D | null => {
	const context = canvas.getContext('2d');
	if (!context) return null;
	const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
	gradient.addColorStop(0, '#32463e');
	gradient.addColorStop(1, '#15201c');
	context.fillStyle = gradient;
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.strokeStyle = 'rgba(255, 255, 255, 0.08)';
	context.lineWidth = 1;
	for (let x = 0; x < canvas.width; x += Math.max(32, canvas.width / 12)) {
		context.beginPath();
		context.moveTo(x, 0);
		context.lineTo(x, canvas.height);
		context.stroke();
	}
	for (let y = 0; y < canvas.height; y += Math.max(32, canvas.height / 8)) {
		context.beginPath();
		context.moveTo(0, y);
		context.lineTo(canvas.width, y);
		context.stroke();
	}
	context.fillStyle = 'rgba(255, 255, 255, 0.42)';
	context.font = `600 ${Math.max(12, Math.round(canvas.height * 0.035))}px "Segoe UI", system-ui, sans-serif`;
	context.textBaseline = 'top';
	context.fillText(label, Math.round(canvas.width * 0.025), Math.round(canvas.height * 0.025));
	return context;
};

const drawGpsAtMidpoint = (
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	avoid: FrameRect | null = null,
): FrameRect | null => {
	const input = previewGpsInput(settings.gpsMapPosition, settings.gpsMapSize, avoid);
	if (!input) return null;
	const map = new GpsMiniMap(input, width, height);
	map.draw(context, input.clipDuration / 2);
	return map.frameRect;
};

/** Stamp of the first clip, or sample values before any clip has been looked up. */
const drawStampPreview = (context: CanvasRenderingContext2D, width: number, height: number, avoid: (FrameRect | null)[]) => {
	if (!stampEnabled(settings)) return;
	const first = planOutput(sortedEntries().filter(isEligible)).clips[0];
	const fromClip = first ? stampInputFor(first, null) : null;
	const info = fromClip?.info;
	const usable = Boolean(info?.placeName || info?.weather || (settings.stampShowTime && !settings.stampShowLocation && !settings.stampShowWeather));
	const input: InfoStampInput = fromClip && usable
		? fromClip
		: {
				showTime: settings.stampShowTime,
				showLocation: settings.stampShowLocation,
				showWeather: settings.stampShowWeather,
				position: settings.stampPosition,
				startTime: fromClip?.startTime ?? Date.now(),
				utcOffsetMinutes: fromClip?.utcOffsetMinutes ?? null,
				info: {
					timeZone: null,
					placeName: 'Place where the clip was filmed',
					location: null,
					weather: { temperature: 24, code: 2, humidity: 60, windSpeed: 12 },
				},
				safeArea: safeAreaFor(settings),
			};
	new InfoStamp({ ...input, avoid }, width, height).draw(context, 0);
};

/** Clock at the start of the first clip, or the current time before any clip is loaded. */
const drawClockPreview = (
	context: CanvasRenderingContext2D,
	width: number,
	height: number,
	avoid: (FrameRect | null)[],
): FrameRect | null => {
	if (!settings.clockEnabled) return null;
	const first = planOutput(sortedEntries().filter(isEligible)).clips.find((clip) => !clip.intro);
	const input = (first && clockInputFor(first, null)) ?? {
		startTime: Date.now(),
		utcOffsetMinutes: null,
		timeZone: null,
		position: settings.clockPosition,
		size: settings.clockSize,
		showDate: settings.clockShowDate,
		safeArea: safeAreaFor(settings),
	};
	const clock = new ClockOverlay({ ...input, avoid }, width, height);
	clock.draw(context, 0);
	return clock.frameRect;
};

const updateOverlayPreviews = () => {
	updateClockStatus();
	const merge = mergeSettings();
	const forcedRatio = parseAspectRatio(merge.aspectRatio);
	const firstClip = sortedEntries().find(isEligible)?.probe;
	const ratio = forcedRatio ??
		(firstClip && firstClip.width > 0 && firstClip.height > 0
			? firstClip.width / firstClip.height
			: settings.orientation === 'portrait' ? 9 / 16 : 16 / 9);
	const previewLongEdge = 640;
	const outputWidth = ratio >= 1 ? previewLongEdge : Math.round(previewLongEdge * ratio);
	const outputHeight = ratio >= 1 ? Math.round(previewLongEdge / ratio) : previewLongEdge;
	ui.overlayPreview.width = outputWidth;
	ui.overlayPreview.height = outputHeight;
	ui.overlayPreviewLabel.textContent =
		`${merge.aspectRatio === 'auto' ? 'Auto' : merge.aspectRatio} preview · ${outputWidth}×${outputHeight}`;
	const outputContext = drawPreviewBackground(ui.overlayPreview, 'VIDEO PREVIEW');
	if (outputContext) {
		const safeArea = safeAreaFor(merge);
		const title = renderTitleOverlay(merge, outputWidth, outputHeight, safeArea);
		if (title) outputContext.drawImage(title.canvas, title.x, title.y);
		const titleRect = overlayRect(title, outputWidth, outputHeight);
		const mapRect = drawGpsAtMidpoint(outputContext, outputWidth, outputHeight, safeArea ? titleRect : null);
		const clockRect = drawClockPreview(outputContext, outputWidth, outputHeight, [titleRect, mapRect]);
		drawStampPreview(outputContext, outputWidth, outputHeight, [titleRect, mapRect, clockRect]);
	}

	ui.overlayPreviewNote.textContent =
		(gpsTrack
			? 'Shows the title style and the mini map at the route midpoint.'
			: 'Shows the title style. Add a GPS file to preview the mini map here too.') +
		(stampEnabled(settings) ? ' The stamp shows the first clip (or sample values until it is looked up).' : '');
	schedulePlayerUpdate();
};

// ---------------------------------------------------------------------------
// Live output preview
// ---------------------------------------------------------------------------

let playerSeeking = false;

const renderPlayerState = (state: PreviewState) => {
	setIconLabel(ui.playerPlay, state.playing ? 'pause' : 'play', state.playing ? 'Pause' : 'Play');
	ui.playerPlay.disabled = state.count === 0;
	ui.playerPrev.disabled = state.count === 0;
	ui.playerNext.disabled = state.count === 0 || state.index >= state.count - 1;
	ui.playerSeek.disabled = state.count === 0;
	ui.playerSeek.max = String(Math.max(0.01, state.duration));
	if (!playerSeeking) ui.playerSeek.value = String(state.time);
	ui.playerTime.textContent = `${formatPreviewTime(state.time)} / ${formatPreviewTime(state.duration)}`;
	setIconLabel(ui.playerMute, state.muted ? 'volume-x' : 'volume-2', state.muted ? 'Unmute preview' : 'Mute preview', true);
	ui.playerMute.setAttribute('aria-pressed', String(state.muted));
	ui.playerMute.title = state.muted ? 'Unmute preview' : 'Mute preview';
	ui.playerNote.textContent =
		state.count === 0
			? 'Choose a folder to preview the output here.'
			: `Clip ${state.index + 1}/${state.count}: ${state.name}`;
};

const player = new PreviewPlayer(ui.playerCanvas, renderPlayerState);
let playerTimer = 0;

/** Rebuilds the preview from the current clips and settings; debounced, as render() runs often. */
const schedulePlayerUpdate = () => {
	clearTimeout(playerTimer);
	playerTimer = window.setTimeout(updatePlayer, 120);
};

const updatePlayer = () => {
	const merge = mergeSettings();
	const highlight = merge.outputMode === 'highlight';
	const eligible = sortedEntries().filter(isEligible);
	const { clips } = planOutput(eligible);
	const first = eligible[0]?.probe;
	const forced = parseAspectRatio(merge.aspectRatio);
	const output = first
		? resolveOutputSize(merge.resolution, merge.aspectRatio, first.width, first.height)
		: forced !== null && forced < 1
			? { width: 1080, height: Math.round(1080 / forced) }
			: { width: 1920, height: 1080 };
	const ratio = output.width / output.height;
	const width = ratio >= 1 ? PLAYER_LONG_EDGE : Math.round(PLAYER_LONG_EDGE * ratio);
	const height = ratio >= 1 ? Math.round(PLAYER_LONG_EDGE / ratio) : PLAYER_LONG_EDGE;
	const fit = outputFit(merge);
	const safeArea = safeAreaFor(merge);
	const title = renderTitleOverlay(merge, width, height, safeArea);
	const titleRect = overlayRect(title, width, height);
	const gps = gpsInputsFor(clips, safeArea ? titleRect : null);
	const introCount = clips.filter((clip) => clip.intro).length;

	// Same transition rules as the worker, so the preview shows exactly what will be encoded.
	const transitionsFor = (clip: PlannedClip, index: number) => {
		if (highlight) return segmentTransitions(merge.transition, index, clips.length, clip.seconds);
		if (introCount > 0 && index <= introCount) {
			return segmentTransitions(merge.introTransition, index, introCount + 1, clip.seconds);
		}
		return null;
	};

	const segments: PreviewSegment[] = clips.map((clip, index) => ({
		id: clip.key,
		name: clip.intro ? `${clip.entry.path} (intro)` : clip.entry.path,
		file: clip.entry.file,
		start: clip.segment?.start ?? 0,
		seconds: clip.seconds,
		transitions: transitionsFor(clip, index),
		titleIntro: (highlight || introCount > 0) && index === 0,
		titleOutro: clip.intro && index === introCount - 1,
		intro: clip.intro,
		gps: gps.get(clip.key) ?? null,
		stamp: stampInputFor(clip, clip.intro ? null : titleRect),
		clock: clockInputFor(clip, clip.intro ? null : titleRect),
		seed: index * 7919 + 17,
	}));

	player.setComposition({
		width,
		height,
		fit,
		blurredBackdrop: highlight && fit === 'contain',
		title,
		introTitle: introCount > 0 ? renderIntroTitle(merge, width, height) : null,
		safeArea,
		segments,
	});

	const total = clips.reduce((sum, clip) => sum + clip.seconds, 0);
	const shape = output.width > output.height ? 'landscape' : output.width < output.height ? 'vertical' : 'square';
	ui.playerLabel.textContent =
		`${highlight ? 'Highlight' : introCount > 0 ? 'Intro teaser + full merge' : 'Full merge'} · ${merge.aspectRatio === 'auto' ? shape : `${merge.aspectRatio} ${shape}`} · ` +
		`${formatSize(output)} · ${formatPreviewTime(total)}`;
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const statusLabel = (entry: ClipEntry): { text: string; className: string } => {
	if (entry.status === 'probing' || entry.status === 'pending') return { text: 'Reading…', className: 'pill-muted' };
	if (entry.status === 'unreadable') return { text: entry.note || 'Unreadable', className: 'pill-bad' };
	if (entry.status === 'encoding') return { text: 'Encoding…', className: 'pill-warn' };
	if (entry.status === 'merged') return { text: 'Merged', className: 'pill-ok' };
	if (entry.status === 'failed') return { text: entry.note || 'Failed', className: 'pill-bad' };
	if (!entry.included) return { text: 'Excluded', className: 'pill-muted' };
	if (!orientationMatches(entry)) return { text: 'Wrong orientation', className: 'pill-warn' };
	return { text: 'Ready', className: 'pill-ok' };
};

const formatClipTime = (seconds: number): string =>
	`${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;

/** Pill that says what voice removal did with a clip, so a missed voice is never a surprise. */
const voiceLabel = (report: VoiceReport): { icon: IconName; text: string; className: string; title: string } => {
	if (report.status === 'removed') {
		return {
			icon: 'mic-off',
			text: `Voice removed · ${report.seconds.toFixed(1)}s`,
			className: 'pill-ok',
			title:
				`Speech replaced by background sound in ${report.passages.length} passage${report.passages.length === 1 ? '' : 's'}: ` +
				report.passages.map((passage) => `${formatClipTime(passage.start)}–${formatClipTime(passage.end)}`).join(', '),
		};
	}
	if (report.status === 'not-detected') {
		return {
			icon: 'mic',
			text: 'No voice detected · sound kept',
			className: 'pill-warn',
			title:
				'No speech was found, so this clip keeps its original sound. If someone does talk in it, ' +
				'try "Remove voices (strict)" or exclude the clip.',
		};
	}
	if (report.status === 'no-audio') {
		return report.message
			? { icon: 'volume-x', text: 'Audio not decodable · silent', className: 'pill-muted', title: report.message }
			: { icon: 'volume-x', text: 'No audio track', className: 'pill-muted', title: 'This clip has no sound to clean.' };
	}
	return {
		icon: 'triangle-alert',
		text: 'Voice removal failed · muted',
		className: 'pill-bad',
		title: `${report.message ?? 'Unknown error'}. The clip was muted so no speech leaks into the output.`,
	};
};

const render = () => {
	const list = sortedEntries();
	const fragment = document.createDocumentFragment();
	const manual = settings.sortKey === 'manual';
	let order = 0;

	for (const [index, entry] of list.entries()) {
		const eligible = isEligible(entry);
		if (eligible) order++;

		const row = document.createElement('tr');
		row.dataset.id = entry.id;
		if (!eligible) row.classList.add('excluded');
		if (entry.status === 'encoding') row.classList.add('active');

		const checkCell = document.createElement('td');
		const checkbox = document.createElement('input');
		checkbox.type = 'checkbox';
		checkbox.checked = entry.included;
		checkbox.disabled = merging;
		checkbox.setAttribute('aria-label', `Include ${entry.path}`);
		checkbox.title = `Include ${entry.path}`;
		checkbox.addEventListener('change', () => {
			entry.included = checkbox.checked;
			render();
		});
		checkCell.append(checkbox);

		const orderCell = document.createElement('td');
		orderCell.className = 'col-order';
		const orderNumber = document.createElement('span');
		orderNumber.className = 'order-number';
		orderNumber.textContent = eligible ? String(order) : '—';
		if (manual) {
			row.draggable = !merging;
			const handle = document.createElement('span');
			handle.className = 'drag-handle';
			handle.append(icon('grip-vertical'));
			handle.title = 'Drag to reorder';
			handle.setAttribute('aria-hidden', 'true');
			const moveButton = (direction: 'up' | 'down') => {
				const button = document.createElement('button');
				button.type = 'button';
				button.className = 'btn btn-white clip-move-button';
				button.append(icon(direction === 'up' ? 'chevron-up' : 'chevron-down'));
				button.disabled = merging || (direction === 'up' ? index === 0 : index === list.length - 1);
				const label = `Move ${entry.path} ${direction}`;
				button.title = label;
				button.setAttribute('aria-label', label);
				button.addEventListener('click', () => moveClip(entry.id, index + (direction === 'up' ? -1 : 1)));
				return button;
			};
			const actions = document.createElement('span');
			actions.className = 'clip-move-actions';
			actions.append(moveButton('up'), moveButton('down'));
			orderCell.append(handle, orderNumber, actions);
		} else {
			orderCell.append(orderNumber);
		}

		const thumbCell = document.createElement('td');
		thumbCell.className = 'col-thumb';
		if (entry.thumbnailUrl) {
			const thumb = document.createElement('img');
			thumb.className = 'thumb';
			thumb.src = entry.thumbnailUrl;
			thumb.alt = `First frames of ${entry.path}`;
			thumb.title = entry.path;
			thumbCell.append(thumb);
		} else {
			const placeholder = document.createElement('span');
			placeholder.className = 'thumb thumb-empty';
			placeholder.append(icon(entry.probe ? 'image-off' : 'loader'));
			placeholder.title = entry.probe ? 'No preview frame could be decoded' : 'Reading video…';
			thumbCell.append(placeholder);
		}

		const nameCell = document.createElement('td');
		const name = document.createElement('span');
		name.className = 'name';
		name.textContent = entry.path;
		name.title = entry.path;
		nameCell.append(name);
		const stampSummary = stampSummaryOf(entry);
		if (stampSummary) {
			const meta = document.createElement('span');
			meta.className = 'clip-meta';
			stampSummary.forEach((part, partIndex) => {
				if (partIndex > 0) meta.append(document.createTextNode(' · '));
				const item = document.createElement('span');
				item.className = 'clip-meta-part';
				item.append(icon(part.icon), document.createTextNode(part.text));
				meta.append(item);
			});
			meta.title = stampSummary.map((part) => part.text).join(' · ');
			nameCell.append(meta);
		}
		if (entry.voice) {
			const voice = voiceLabel(entry.voice);
			const voicePill = document.createElement('span');
			voicePill.className = `pill ${voice.className} voice-pill`;
			voicePill.append(icon(voice.icon), document.createTextNode(voice.text));
			voicePill.title = voice.title;
			nameCell.append(voicePill);
		}

		const sizeCell = document.createElement('td');
		sizeCell.textContent = formatBytes(entry.size);

		const resolutionCell = document.createElement('td');
		resolutionCell.textContent = entry.probe?.ok ? `${entry.probe.width}×${entry.probe.height}` : '—';

		const orientationCell = document.createElement('td');
		orientationCell.textContent = entry.probe?.ok ? entry.probe.orientation : '—';

		const lengthCell = document.createElement('td');
		lengthCell.textContent = entry.probe?.ok ? formatDuration(entry.probe.duration) : '—';

		const createdCell = document.createElement('td');
		createdCell.textContent = formatDate(entry.probe?.createdAt ?? null);
		if (entry.probe?.createdAt && entry.probe.createdAtSource) {
			createdCell.title = `Recording time read from the ${CREATION_DATE_SOURCE_LABELS[entry.probe.createdAtSource]}.`;
		} else if (entry.probe) {
			createdCell.title =
				'No recording time in the metadata tags, the container header or the file name; ' +
				'the modified date is used for sorting and GPS matching.';
		}

		const modifiedCell = document.createElement('td');
		modifiedCell.textContent = formatDate(entry.lastModified);

		const statusCell = document.createElement('td');
		const status = statusLabel(entry);
		const pill = document.createElement('span');
		pill.className = `pill ${status.className}`;
		pill.textContent = status.text;
		if (entry.note) pill.title = entry.note;
		statusCell.append(pill);

		row.append(
			checkCell,
			orderCell,
			thumbCell,
			nameCell,
			sizeCell,
			resolutionCell,
			orientationCell,
			lengthCell,
			createdCell,
			modifiedCell,
			statusCell,
		);
		fragment.append(row);
	}

	ui.clipRows.replaceChildren(fragment);
	ui.clipEmpty.classList.toggle('hidden', entries.length > 0);
	ui.clipCount.textContent = `${order} / ${entries.length}`;
	updateSummary();
	updateOverlayPreviews();
	scheduleStampRefresh();
};

const updateSummary = () => {
	const eligible = sortedEntries().filter(isEligible);
	const totalSource = eligible.reduce((sum, entry) => sum + plannedSeconds(entry), 0);
	const probing = entries.some((entry) => entry.status === 'pending' || entry.status === 'probing');

	if (entries.length === 0) {
		ui.mergeSummary.textContent = 'Nothing to merge yet.';
		ui.highlightInfo.textContent = 'Choose a folder: every clip will get its own moment in the reel.';
		ui.introInfo.textContent = settings.introEnabled ? 'Choose a folder: every clip gets a moment in the teaser.' : '';
	} else if (eligible.length === 0) {
		ui.mergeSummary.textContent = probing
			? 'Reading video metadata…'
			: isHighlight() ? 'No clip is selected.' : 'No clip matches the current orientation filter.';
		ui.highlightInfo.textContent = '';
		ui.introInfo.textContent = '';
	} else if (isHighlight()) {
		const merge = mergeSettings();
		const { clips, highlight } = planOutput(eligible);
		const total = highlight?.totalSeconds ?? 0;
		const output = resolveOutputSize(
			merge.resolution,
			merge.aspectRatio,
			eligible[0].probe?.width ?? 0,
			eligible[0].probe?.height ?? 0,
		);
		const resolvedFps = resolveFrameRate(
			settings.frameRate,
			eligible.map((entry) => entry.probe?.frameRate ?? null),
		);
		const reframed = eligible.filter((entry) => isCropped(entry.probe?.width ?? 0, entry.probe?.height ?? 0, output)).length;
		const perClip = highlight?.secondsPerClip ?? 0;
		ui.mergeSummary.textContent =
			`Highlight reel · ${clips.length} clip${clips.length === 1 ? '' : 's'} · ≈ ${formatPreviewTime(total)}` +
			` · ${merge.aspectRatio} ${formatSize(output)}` +
			`${reframed > 0 ? ` · ${reframed} ${merge.highlightFraming === 'blur' ? 'framed over a blurred background' : 'cropped to fill'}` : ''}` +
			` · ${TRANSITION_LABELS[merge.transition]}` +
			`${settings.title.trim() ? ` · ${TEXT_STYLE_LABELS[merge.textStyle]} title` : ''}` +
			` · ${settings.frameRate === 'auto' ? `auto ${formatFrameRate(resolvedFps)}` : formatFrameRate(resolvedFps)}` +
			`${settings.stabilize === 'off' ? '' : ` · ${STABILIZER_LABELS[settings.stabilize]} stabilization`}` +
			`${settings.faceBlur === 'off' ? '' : ` · ${FACE_BLUR_LABELS[settings.faceBlur]}`}` +
			`${settings.voiceRemoval === 'off' ? '' : ` · ${VOICE_REMOVAL_LABELS[settings.voiceRemoval]}`}` +
			`${stampEnabled(settings) ? ' · time/place/weather stamp' : ''}` +
			`${settings.clockEnabled ? ' · clock' : ''}` +
			`${gpsTrack ? ' · GPS mini map' : ''}` +
			`${probing ? ' · still reading metadata…' : ''}`;
		ui.highlightInfo.textContent =
			`${clips.length} clip${clips.length === 1 ? '' : 's'} × ${perClip.toFixed(perClip < 1 ? 2 : 1)}s = ${formatPreviewTime(total)} ` +
			`(limit ${settings.highlightMaxSeconds}s).` +
			(highlight?.shortened
				? ` Segments were shortened from ${settings.highlightClipSeconds}s so that all ${clips.length} clips fit.`
				: total < settings.highlightMaxSeconds - 0.05 && clips.length > 0
					? ' Every clip is in, with room to spare.'
					: '');
	} else {
		const trimmed = eligible.filter((entry) => settings.maxClipSeconds > 0 && (entry.probe?.duration ?? 0) > settings.maxClipSeconds).length;
		const resolvedFps = resolveFrameRate(
			settings.frameRate,
			eligible.map((entry) => entry.probe?.frameRate ?? null),
		);
		// The first eligible clip defines the output frame, exactly like the worker computes it.
		const output = resolveOutputSize(
			settings.resolution,
			settings.aspectRatio,
			eligible[0].probe?.width ?? 0,
			eligible[0].probe?.height ?? 0,
		);
		const framesFollowFirstClip = settings.resolution === 'auto' && settings.aspectRatio === 'auto';
		const keepWhole = mergeSettings().keepOriginalRatio;
		const reshaped = eligible.filter((entry) => isCropped(entry.probe?.width ?? 0, entry.probe?.height ?? 0, output)).length;
		const cropped =
			resolveFitMode(settings.resolution, settings.aspectRatio, settings.fit, keepWhole) === 'cover' ? reshaped : 0;
		const { intro } = planOutput(eligible);
		ui.introInfo.textContent = !settings.introEnabled
			? ''
			: intro
				? `${eligible.length} moments × ${intro.secondsPerClip.toFixed(intro.secondsPerClip < 1 ? 2 : 1)}s = ` +
					`${formatPreviewTime(intro.totalSeconds)} teaser (limit ${settings.introMaxSeconds}s), then the full ` +
					`${formatDuration(totalSource)} video.` +
					(intro.shortened ? ` Moments were shortened from ${settings.introClipSeconds}s so every clip is in.` : '')
				: 'The teaser needs at least 2 clips.';
		ui.mergeSummary.textContent =
			`${eligible.length} clip${eligible.length === 1 ? '' : 's'} · merged length ≈ ${formatDuration(totalSource + (intro?.totalSeconds ?? 0))}` +
			`${intro ? ` · opens with a ${formatPreviewTime(intro.totalSeconds)} intro teaser` : ''}` +
			`${trimmed > 0 ? ` · ${trimmed} will be trimmed to ${settings.maxClipSeconds}s` : ''}` +
			` · ${framesFollowFirstClip ? `auto ${formatSize(output)}` : formatSize(output)}` +
			`${cropped > 0 ? ` · ${cropped} will be cropped to fit` : ''}` +
			`${keepWhole && reshaped > 0 ? ` · ${reshaped} kept whole in their original ratio (black bars)` : ''}` +
			` · ${settings.frameRate === 'auto' ? `auto ${formatFrameRate(resolvedFps)}` : formatFrameRate(resolvedFps)}` +
			`${settings.stabilize === 'off' ? '' : ` · ${STABILIZER_LABELS[settings.stabilize]} stabilization`}` +
			`${settings.faceBlur === 'off' ? '' : ` · ${FACE_BLUR_LABELS[settings.faceBlur]}`}` +
			`${settings.voiceRemoval === 'off' ? '' : ` · ${VOICE_REMOVAL_LABELS[settings.voiceRemoval]}`}` +
			`${stampEnabled(settings) ? ' · time/place/weather stamp' : ''}` +
			`${settings.clockEnabled ? ' · clock' : ''}` +
			`${gpsTrack ? ` · ${describeGpsMatches(eligible, gpsTrack)}` : ''}` +
			`${probing ? ' · still reading metadata…' : ''}` +
			(settings.sortKey === 'manual'
				? ' · order: manual'
				: ` · order: ${settings.sortKey} ${settings.sortDirection === 'asc' ? 'ascending' : 'descending'}`);
	}

	ui.start.disabled = merging || starting || probing || eligible.length === 0;
	ui.start.title = probing ? 'Waiting for video metadata…' : '';
};

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

const probeEntry = (entry: ClipEntry): Promise<ProbeResult> =>
	new Promise<ProbeResult>((resolve) => {
		const target = nextProbeWorker();
		pendingProbes.set(entry.id, { resolve, worker: target });
		target.postMessage({ type: 'probe', id: entry.id, file: entry.file } satisfies WorkerInMessage);
	});

/**
 * Summarises where the recording times came from, so a folder that falls back to modified dates is
 * visible in the log instead of only in a per-row tooltip.
 */
const reportCreationDateSources = (probed: ClipEntry[]) => {
	const readable = probed.filter((entry) => entry.probe?.ok);
	if (readable.length === 0) return;

	const counts = new Map<CreationDateSource, number>();
	for (const entry of readable) {
		const source = createdAtSourceOf(entry);
		counts.set(source, (counts.get(source) ?? 0) + 1);
	}

	const order: CreationDateSource[] = ['metadata', 'container', 'filename', 'modified'];
	const parts = order
		.filter((source) => counts.has(source))
		.map((source) => `${counts.get(source)} from the ${CREATION_DATE_SOURCE_LABELS[source]}`);
	const missing = counts.get('modified') ?? 0;
	addLog(
		`Recording time: ${parts.join(', ')}.` +
			(missing > 0 ? ` ${missing} clip${missing === 1 ? ' has no date of its own' : 's have no date of their own'}.` : ''),
		missing === readable.length ? 'warn' : 'info',
	);
};

const probeAll = async () => {
	const queue = entries.filter((entry) => entry.status === 'pending');
	if (queue.length === 0) return;

	// Match the pool to the machine: enough threads to keep the disk and the decoders busy, but
	// never so many that the browser starts fighting itself over memory.
	const profile = await detectHardware();
	const poolSize = Math.max(1, Math.min(PROBE_POOL_LIMIT, Math.floor(profile.cores / 3), queue.length));
	growProbePool(poolSize);
	const concurrency = Math.min(queue.length, Math.max(PROBE_CONCURRENCY, poolSize * 2));

	let done = 0;
	let cursor = 0;
	const total = queue.length;
	ui.probeStatus.textContent = `Reading metadata 0/${total}…`;

	const runNext = async (): Promise<void> => {
		while (cursor < queue.length) {
			const entry = queue[cursor++];
			entry.status = 'probing';
			const result = await probeEntry(entry);
			entry.probe = result;
			if (result.thumbnail) {
				if (entry.thumbnailUrl) URL.revokeObjectURL(entry.thumbnailUrl);
				entry.thumbnailUrl = URL.createObjectURL(result.thumbnail);
			}
			if (result.ok) {
				entry.status = 'ready';
				entry.note = '';
			} else {
				entry.status = 'unreadable';
				entry.note = result.error ?? 'Unreadable';
				entry.included = false;
			}
			done++;
			ui.probeStatus.textContent = `Reading metadata ${done}/${total}…`;
			if (done % 4 === 0 || done === total) render();
		}
	};

	await Promise.all(Array.from({ length: concurrency }, runNext));
	ui.probeStatus.textContent = `${entries.filter((entry) => entry.probe?.ok).length} readable of ${entries.length}`;
	reportCreationDateSources(queue);
	render();
};

// ---------------------------------------------------------------------------
// Folder handling
// ---------------------------------------------------------------------------

const addFiles = (files: { file: File; path: string }[]) => {
	// Any in-flight directory scan must not overwrite this list.
	scanToken++;
	for (const entry of entries) {
		if (entry.thumbnailUrl) URL.revokeObjectURL(entry.thumbnailUrl);
	}
	entries = files.map(({ file, path }) => ({
		id: `clip-${++idCounter}`,
		name: file.name,
		path,
		file,
		size: file.size,
		lastModified: file.lastModified,
		probe: null,
		thumbnailUrl: null,
		status: 'pending' as ClipStatus,
		note: '',
		included: true,
		voice: null,
	}));
	render();
	void probeAll();
};

const collectFromDirectory = async (
	handle: FileSystemDirectoryHandle,
	prefix: string,
	recursive: boolean,
	out: { file: File; path: string }[],
) => {
	for await (const child of handle.values()) {
		if (child.kind === 'file') {
			const file = await (child as FileSystemFileHandle).getFile();
			if (isVideoFile(file)) out.push({ file, path: `${prefix}${file.name}` });
		} else if (recursive && child.kind === 'directory') {
			await collectFromDirectory(child as FileSystemDirectoryHandle, `${prefix}${child.name}/`, true, out);
		}
	}
};

const scanDirectory = async () => {
	if (!directoryHandle) return;
	const token = ++scanToken;
	const handle = directoryHandle;
	const label = directoryLabel;
	ui.folderInfo.textContent = `Scanning “${label}”…`;
	const found: { file: File; path: string }[] = [];
	try {
		await collectFromDirectory(handle, '', settings.recursive, found);
	} catch (error) {
		addLog(`Could not read the folder: ${error instanceof Error ? error.message : String(error)}`, 'error');
	}
	// A newer scan (or another folder) started meanwhile - drop this stale result.
	if (token !== scanToken) return;
	ui.folderInfo.textContent = `“${label}” — ${found.length} video file${found.length === 1 ? '' : 's'} found. Files stay on your disk.`;
	ui.rescan.disabled = false;
	addFiles(found);
};

const pickFolder = async () => {
	if (!window.showDirectoryPicker) {
		ui.fallbackWrap.classList.remove('hidden');
		ui.folderInput.click();
		return;
	}
	try {
		const handle = await window.showDirectoryPicker({ id: 'auto-video-fusion', mode: 'readwrite' });
		directoryHandle = handle;
		directoryLabel = handle.name;
		manualOrder = [];
		await scanDirectory();
	} catch (error) {
		if ((error as DOMException)?.name !== 'AbortError') {
			addLog(`Folder selection failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
		}
	}
};

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

const setBusy = (busy: boolean) => {
	merging = busy;
	const controls: HTMLElement[] = [
		ui.pickFolder,
		ui.rescan,
		ui.recursive,
		ui.orientation,
		ui.keepRatio,
		ui.maxClip,
		ui.titleText,
		ui.titlePosition,
		ui.titleColor,
		ui.titleColorHex,
		ui.titleScale,
		ui.titleStyle,
		ui.modeMerge,
		ui.modeHighlight,
		ui.formatVertical,
		ui.formatLandscape,
		ui.highlightSeconds,
		ui.highlightMax,
		ui.highlightPick,
		ui.highlightFraming,
		ui.transition,
		ui.introEnabled,
		ui.introSeconds,
		ui.introMax,
		ui.introPick,
		ui.introTransition,
		ui.resolution,
		ui.aspectRatio,
		ui.frameRate,
		ui.acceleration,
		ui.stabilize,
		ui.faceBlur,
		ui.voiceRemoval,
		ui.stampTime,
		ui.stampLocation,
		ui.stampWeather,
		ui.stampAll,
		ui.stampPosition,
		ui.clockEnabled,
		ui.clockPosition,
		ui.clockSize,
		ui.clockDate,
		ui.gpsFile,
		ui.gpsClear,
		ui.gpsPosition,
		ui.gpsSize,
		ui.gpsBackground,
		ui.gpsRotation,
		ui.gpsOpacity,
		ui.gpsTolerance,
		ui.gpsShowSpeed,
		ui.gpsShowAltitude,
		ui.gpsShowDistance,
		ui.gpsShowCoordinates,
		ui.gpsShowDateTime,
		ui.sortKey,
		ui.sortDir,
		ui.selectAll,
		ui.selectNone,
		ui.folderInput,
	];
	for (const control of controls) (control as HTMLInputElement).disabled = busy;
	updateSortButton();
	renderGpsInfoOrder();
	applyModeState();
	ui.start.classList.toggle('hidden', busy);
	ui.cancel.classList.toggle('hidden', !busy);
	ui.cancel.disabled = false;
	if (busy) ui.progressWrap.classList.remove('hidden');
};

const resetProgressUi = () => {
	ui.progressWrap.classList.remove('hidden');
	ui.progressBar.style.width = '0%';
	ui.progressPercent.textContent = '0%';
	ui.progressCurrent.textContent = 'Preparing…';
	ui.progressEta.textContent = '';
	ui.statElapsed.textContent = '0:00';
	ui.statEta.textContent = '—';
	ui.statEncoded.textContent = '0:00 / 0:00';
	ui.statFps.textContent = '0 fps';
	ui.statBytes.textContent = '0 B';
	ui.statClip.textContent = '0 / 0';
};

const showProgress = (progress: MergeProgress) => {
	const ratio = progress.totalSeconds > 0 ? Math.min(1, progress.processedSeconds / progress.totalSeconds) : 0;
	const percent = Math.round(ratio * 100);
	ui.progressBar.style.width = `${percent}%`;
	ui.progressPercent.textContent = `${percent}%`;
	ui.progressCurrent.textContent = progress.currentName ? `Clip ${Math.min(progress.currentIndex + 1, progress.totalItems)}/${progress.totalItems}: ${progress.currentName}` : '';
	ui.progressEta.textContent = progress.etaMs !== null ? `~${formatClock(progress.etaMs)} left` : '';
	ui.statElapsed.textContent = formatClock(progress.elapsedMs);
	ui.statEta.textContent = progress.etaMs !== null ? formatClock(progress.etaMs) : '—';
	ui.statEncoded.textContent = `${formatDuration(progress.processedSeconds)} / ${formatDuration(progress.totalSeconds)}`;
	ui.statFps.textContent = `${progress.fps.toFixed(1)} fps`;
	ui.statBytes.textContent = outputIsBuffer ? 'in memory' : formatBytes(progress.bytesWritten);
	ui.statClip.textContent = `${Math.min(progress.currentIndex + 1, progress.totalItems)} / ${progress.totalItems}`;
};

const createOutputTarget = async (
	fileName: string,
): Promise<{ target: MergeTarget; where: string; handle?: FileSystemFileHandle; discard?: () => Promise<void> } | null> => {
	if (directoryHandle) {
		try {
			const permission = (await directoryHandle.requestPermission?.({ mode: 'readwrite' })) ?? 'granted';
			if (permission === 'granted') {
				const directory = directoryHandle;
				const handle = await directory.getFileHandle(fileName, { create: true });
				return {
					target: { kind: 'file', handle },
					where: `${directoryLabel}/${fileName}`,
					handle,
					discard: () => directory.removeEntry(fileName),
				};
			}
		} catch (error) {
			addLog(`Cannot write into the source folder (${error instanceof Error ? error.message : String(error)}).`, 'warn');
		}
	}

	if (window.showSaveFilePicker) {
		try {
			const handle = await window.showSaveFilePicker({
				suggestedName: fileName,
				types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
			});
			generatedOutputs.add(handle.name);
			return {
				target: { kind: 'file', handle },
				where: handle.name,
				handle,
				// The parent folder is unknown here, so the best we can do is empty the file.
				discard: async () => {
					const writable = await handle.createWritable();
					await writable.close();
				},
			};
		} catch (error) {
			if ((error as DOMException)?.name === 'AbortError') return null;
			addLog(`Save dialog failed: ${error instanceof Error ? error.message : String(error)}`, 'warn');
		}
	}

	// No picker available (e.g. Firefox/Safari): stream into private browser storage instead of
	// building the whole file in memory, then hand it to the user as a download.
	try {
		const opfs = await navigator.storage.getDirectory();
		await releaseTemporaryOutput();
		const handle = await opfs.getFileHandle(fileName, { create: true });
		temporaryOutput = { directory: opfs, handle };
		return {
			target: { kind: 'file', handle },
			where: 'browser storage (offered as a download)',
			handle,
			discard: () => releaseTemporaryOutput(),
		};
	} catch {
		return { target: { kind: 'buffer' }, where: 'memory (offered as a download)' };
	}
};

let outputLocation = '';
let outputFileName = 'merged.mp4';
let outputIsBuffer = false;
let outputFileHandle: FileSystemFileHandle | null = null;
let discardOutput: (() => Promise<void>) | null = null;
let temporaryOutput: { directory: FileSystemDirectoryHandle; handle: FileSystemFileHandle } | null = null;

/** Drops the previous temporary (private storage) output so it cannot pile up on disk. */
const releaseTemporaryOutput = async () => {
	if (downloadUrl) {
		URL.revokeObjectURL(downloadUrl);
		downloadUrl = null;
	}
	if (!temporaryOutput) return;
	const previous = temporaryOutput;
	temporaryOutput = null;
	try {
		await previous.directory.removeEntry(previous.handle.name);
	} catch {
		/* nothing to clean up */
	}
};

/** Removes staging files left behind by earlier sessions (e.g. after a reload or a crash). */
const cleanupTemporaryOutputs = async () => {
	try {
		const opfs = await navigator.storage.getDirectory();
		const stale: string[] = [];
		for await (const [name] of opfs.entries()) {
			if (OUTPUT_NAME_PATTERN.test(name)) stale.push(name);
		}
		for (const name of stale) {
			await opfs.removeEntry(name).catch(() => undefined);
		}
	} catch {
		/* private storage unavailable - nothing to clean */
	}
};

const publishOutputActions = async (buffer: ArrayBuffer | null) => {
	let blob: Blob | null = null;
	if (buffer) {
		blob = new Blob([buffer], { type: 'video/mp4' });
	} else if (outputFileHandle) {
		// A file-backed Blob lets the browser open the result without copying it into memory.
		blob = await outputFileHandle.getFile();
	}
	if (!blob) return;

	if (downloadUrl) URL.revokeObjectURL(downloadUrl);
	downloadUrl = URL.createObjectURL(blob);
	ui.download.href = downloadUrl;
	ui.download.download = outputFileName;
	ui.openOutput.href = downloadUrl;
	ui.openOutput.classList.remove('hidden');
	ui.download.classList.remove('hidden');
};

const discardPartialOutput = async () => {
	if (!discardOutput) return;
	const discard = discardOutput;
	discardOutput = null;
	try {
		await discard();
		addLog('Partial output file removed.', 'warn');
	} catch (error) {
		addLog(`Could not remove the partial output file: ${error instanceof Error ? error.message : String(error)}`, 'warn');
	}
};

const startMerge = async () => {
	if (merging || starting) return;
	starting = true;
	try {
		readSettingsFromForm();

		const eligible = sortedEntries().filter(isEligible);
		if (eligible.length === 0) {
			addLog('Nothing to merge - no clip matches the current filters.', 'warn');
			return;
		}
		if (entries.some((entry) => entry.status === 'pending' || entry.status === 'probing')) {
			addLog('Still reading video metadata - try again in a moment.', 'warn');
			return;
		}

		ui.download.classList.add('hidden');
		ui.openOutput.classList.add('hidden');
		const highlight = isHighlight();
		const { clips, highlight: highlightPlan, intro: introPlan } = planOutput(eligible);
		if (clips.length === 0) {
			addLog('Nothing to render - none of the selected clips has a readable length.', 'warn');
			return;
		}
		outputFileName = `${highlight ? 'highlight' : 'merged'}-${timestampSlug()}.mp4`;
		generatedOutputs.add(outputFileName);

		if (stampEnabled(settings)) {
			ui.start.disabled = true;
			addLog('Looking up place names and weather for the stamp…');
			await refreshStampInfo(clips);
			const fullClips = clips.filter((clip) => !clip.intro);
			const located = fullClips.filter((clip) => stampLookups.get(clip.entry.id)?.info.location).length;
			if ((settings.stampShowLocation || settings.stampShowWeather) && located < fullClips.length) {
				addLog(
					`${fullClips.length - located} clip${fullClips.length - located === 1 ? ' has' : 's have'} no location, so the stamp ` +
						'shows only what is known for them.',
					'warn',
				);
			}
		}

		if (settings.clockEnabled) {
			for (const { entry } of clips.filter((clip) => !clip.intro && createdAtSourceOf(clip.entry) === 'modified')) {
				addLog(`"${entry.path}" stores no recording time, so its clock starts at the file's modified time, which can be off.`, 'warn');
			}
		}

		const output = await createOutputTarget(outputFileName);
		if (!output) return;
		outputLocation = output.where;
		outputIsBuffer = output.target.kind === 'buffer';
		outputFileHandle = output.handle ?? null;
		discardOutput = output.discard ?? null;
		// The preview decodes the same files; pausing it leaves the decoders to the render.
		player.pause();

		const items: MergeItem[] = clips.map(({ entry, key, intro, segment, seconds }) => {
			entry.status = 'encoding';
			entry.note = '';
			entry.voice = null;
			return {
				id: key,
				name: intro ? `${entry.path} (intro)` : entry.path,
				file: entry.file,
				plannedSeconds: seconds,
				sourceFrameRate: entry.probe?.frameRate ?? null,
				recordedAt: createdAtOf(entry),
				recordedAtSource: createdAtSourceOf(entry),
				recordedAtUtcOffset: utcOffsetOf(entry),
				recordedLocation: entry.probe?.location ?? null,
				segment,
				stamp: stampEnabled(settings) ? stampLookups.get(entry.id)?.info ?? null : null,
				intro,
			};
		});

		setBusy(true);
		resetProgressUi();
		render();
		if (highlight && highlightPlan) {
			addLog(
				`Creating a ${settings.highlightFormat} highlight reel from ${items.length} clip${items.length === 1 ? '' : 's'} ` +
					`(${formatPreviewTime(highlightPlan.totalSeconds)}) → ${output.where}` +
					(highlightPlan.shortened
						? ` · segments shortened to ${highlightPlan.secondsPerClip.toFixed(2)}s so every clip fits`
						: ''),
			);
		} else {
			const clipCount = clips.length - (introPlan ? clips.filter((clip) => clip.intro).length : 0);
			addLog(
				`Merging ${clipCount} clip${clipCount === 1 ? '' : 's'}` +
					(introPlan ? ` after a ${formatPreviewTime(introPlan.totalSeconds)} intro teaser` : '') +
					` → ${output.where}`,
			);
		}
		send({ type: 'merge', request: { items, settings: mergeSettings(), target: output.target, gpsTrack } });
	} finally {
		starting = false;
		updateSummary();
	}
};

/** End-of-render summary: which clips had their voices removed and which were left as recorded. */
const reportVoiceRemoval = () => {
	if (settings.voiceRemoval === 'off') return;
	const done = entries.filter((entry) => entry.status === 'merged' && entry.voice);
	const named = (list: ClipEntry[]) => list.map((entry) => `"${entry.path}"`).join(', ');
	const removed = done.filter((entry) => entry.voice?.status === 'removed');
	const missed = done.filter((entry) => entry.voice?.status === 'not-detected');
	const failed = done.filter((entry) => entry.voice?.status === 'failed');
	if (removed.length > 0) {
		addLog(`Voice removed in ${removed.length} clip${removed.length === 1 ? '' : 's'}: ${named(removed)}.`, 'ok');
	}
	if (missed.length > 0) {
		addLog(
			`No voice detected in ${missed.length} clip${missed.length === 1 ? '' : 's'}, so ${missed.length === 1 ? 'its' : 'their'} ` +
				`sound was NOT changed: ${named(missed)}. Check them, or use the strict mode.`,
			'warn',
		);
	}
	if (failed.length > 0) {
		addLog(`Voice removal failed and the sound was muted in: ${named(failed)}.`, 'error');
	}
};

const finishMerge = (discardResults = false) => {
	setBusy(false);
	for (const entry of entries) {
		if (entry.status === 'encoding' || (discardResults && entry.status === 'merged')) {
			entry.status = entry.probe?.ok ? 'ready' : 'unreadable';
			entry.note = '';
			entry.voice = null;
		}
	}
	render();
};

// ---------------------------------------------------------------------------
// Worker messages
// ---------------------------------------------------------------------------

function handleWorkerMessage(event: MessageEvent<WorkerOutMessage>) {
	const message = event.data;
	switch (message.type) {
		case 'probed': {
			const pending = pendingProbes.get(message.id);
			pendingProbes.delete(message.id);
			pending?.resolve(message.result);
			break;
		}
		case 'log':
			addLog(message.message, message.level);
			break;
		case 'started':
			addLog(
				`Output: ${message.width}×${message.height} @ ${formatFrameRate(message.frameRate)}, video ${message.videoCodec.toUpperCase()}, audio ${message.audioCodec?.toUpperCase() ?? 'none'}.`,
			);
			break;
		case 'progress':
			showProgress(message.progress);
			for (const entry of entries) {
				if (entry.status === 'encoding') {
					const name = message.progress.currentName;
					const isCurrent = entry.path === name || `${entry.path} (intro)` === name;
					const row = ui.clipRows.querySelector<HTMLTableRowElement>(`tr[data-id="${entry.id}"]`);
					row?.classList.toggle('active', isCurrent);
				}
			}
			break;
		case 'item-done': {
			const entry = entries.find((candidate) => candidate.id === message.id);
			if (entry) {
				entry.status = 'merged';
				entry.note = `Encoded ${formatDuration(message.encodedSeconds)}`;
				entry.voice = message.voice;
			}
			render();
			break;
		}
		case 'item-failed': {
			const entry = entries.find((candidate) => candidate.id === message.id);
			if (entry) {
				entry.status = 'failed';
				entry.note = message.error;
			}
			render();
			break;
		}
		case 'done': {
			discardOutput = null;
			void publishOutputActions(message.buffer);
			addLog(
				`Done in ${formatClock(message.elapsedMs)} — ${formatDuration(message.durationSeconds)} of video, ${formatBytes(message.bytes)} → ${outputLocation}.`,
				'ok',
			);
			ui.progressBar.style.width = '100%';
			ui.progressPercent.textContent = '100%';
			ui.progressCurrent.textContent = 'Finished';
			ui.progressEta.textContent = '';
			ui.statBytes.textContent = formatBytes(message.bytes);
			reportVoiceRemoval();
			finishMerge();
			break;
		}
		case 'canceled':
			addLog('Merge canceled.', 'warn');
			ui.progressCurrent.textContent = 'Canceled';
			void discardPartialOutput();
			finishMerge(true);
			break;
		case 'error':
			addLog(`Merge failed: ${message.message}`, 'error');
			ui.progressCurrent.textContent = 'Failed';
			void discardPartialOutput();
			finishMerge(true);
			break;
	}
}

function handleWorkerError(event: ErrorEvent) {
	const source = event.target instanceof Worker ? event.target : worker;
	const isMergeWorker = source === worker;
	addLog(
		`Background worker crashed: ${event.message}.${isMergeWorker ? ' Restarting it…' : ' Dropping that metadata thread…'}`,
		'error',
	);

	// Unblock everything that was waiting on the dead worker, then bring up a fresh one.
	for (const [id, pending] of pendingProbes) {
		if (pending.worker !== source) continue;
		pending.resolve({
			ok: false,
			error: 'Worker crashed while reading this file',
			width: 0,
			height: 0,
			rotation: 0,
			duration: 0,
			orientation: 'landscape',
			frameRate: null,
			hasAudio: false,
			codec: null,
			createdAt: null,
			createdAtSource: null,
			createdAtUtcOffset: null,
			location: null,
			thumbnail: null,
		});
		pendingProbes.delete(id);
	}

	source.removeEventListener('message', handleWorkerMessage);
	source.removeEventListener('error', handleWorkerError);
	source.terminate();

	if (!isMergeWorker) {
		// A metadata thread is disposable: drop it and let the pool grow again on the next scan.
		const position = probeWorkers.indexOf(source);
		if (position >= 0) probeWorkers.splice(position, 1);
		return;
	}

	worker = createWorker();

	if (merging) {
		ui.progressCurrent.textContent = 'Failed';
		void discardPartialOutput();
	}
	finishMerge(true);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

ui.themeToggle.addEventListener('click', () => {
	settings.theme = settings.theme === 'light' ? 'dark' : 'light';
	applyTheme();
	saveSettings(settings);
});

ui.pickFolder.addEventListener('click', () => void pickFolder());

ui.rescan.addEventListener('click', () => {
	readSettingsFromForm();
	void scanDirectory();
});

ui.folderInput.addEventListener('change', () => {
	const files = Array.from(ui.folderInput.files ?? []).filter(isVideoFile);
	directoryHandle = null;
	directoryLabel = 'selected files';
	manualOrder = [];
	ui.folderInfo.textContent = `${files.length} video file${files.length === 1 ? '' : 's'} selected. The merged file will be offered as a download.`;
	addFiles(files.map((file) => ({ file, path: file.webkitRelativePath || file.name })));
});

for (const control of [
	ui.orientation,
	ui.keepRatio,
	ui.maxClip,
	ui.titleText,
	ui.titlePosition,
	ui.titleScale,
	ui.titleStyle,
	ui.modeMerge,
	ui.modeHighlight,
	ui.formatVertical,
	ui.formatLandscape,
	ui.highlightSeconds,
	ui.highlightMax,
	ui.highlightPick,
	ui.highlightFraming,
	ui.transition,
	ui.introEnabled,
	ui.introSeconds,
	ui.introMax,
	ui.introPick,
	ui.introTransition,
	ui.resolution,
	ui.aspectRatio,
	ui.frameRate,
	ui.acceleration,
	ui.stabilize,
	ui.faceBlur,
	ui.voiceRemoval,
	ui.stampTime,
	ui.stampLocation,
	ui.stampWeather,
	ui.stampPosition,
	ui.clockEnabled,
	ui.clockPosition,
	ui.clockSize,
	ui.clockDate,
	ui.gpsPosition,
	ui.gpsSize,
	ui.gpsBackground,
	ui.gpsRotation,
	ui.gpsOpacity,
	ui.gpsTolerance,
	ui.gpsShowSpeed,
	ui.gpsShowAltitude,
	ui.gpsShowDistance,
	ui.gpsShowCoordinates,
	ui.gpsShowDateTime,
	ui.recursive,
]) {
	control.addEventListener('change', () => {
		readSettingsFromForm();
		// Show the values that are actually used, e.g. after an out-of-range entry was clamped.
		ui.highlightSeconds.value = String(settings.highlightClipSeconds);
		ui.highlightMax.value = String(settings.highlightMaxSeconds);
		ui.clockSize.value = String(settings.clockSize);
		ui.introSeconds.value = String(settings.introClipSeconds);
		ui.introMax.value = String(settings.introMaxSeconds);
		applyModeState();
		render();
	});
}

for (const control of [ui.titleText, ui.titleScale, ui.clockSize, ui.gpsSize, ui.gpsRotation, ui.gpsOpacity]) {
	control.addEventListener('input', () => {
		readSettingsFromForm();
		updateOverlayPreviews();
	});
}

// ---------------------------------------------------------------------------
// Live preview controls
// ---------------------------------------------------------------------------

ui.playerPlay.addEventListener('click', () => player.toggle());
ui.playerCanvas.addEventListener('click', () => player.toggle());
ui.playerPrev.addEventListener('click', () => player.previous());
ui.playerNext.addEventListener('click', () => player.next());
ui.playerMute.addEventListener('click', () => player.setMuted(ui.playerMute.getAttribute('aria-pressed') !== 'true'));
ui.playerSafe.addEventListener('change', () => player.setShowSafeArea(ui.playerSafe.checked));
ui.playerSeek.addEventListener('pointerdown', () => {
	playerSeeking = true;
});
ui.playerSeek.addEventListener('input', () => {
	playerSeeking = true;
	player.seek(Number(ui.playerSeek.value));
});
ui.playerSeek.addEventListener('change', () => {
	playerSeeking = false;
	player.seek(Number(ui.playerSeek.value));
});
ui.playerCanvas.addEventListener('keydown', (event) => {
	if (event.key === ' ' || event.key === 'Enter') {
		event.preventDefault();
		player.toggle();
	}
});

ui.gpsInfoList.addEventListener('click', (event) => {
	const target = event.target;
	if (!(target instanceof Element)) return;
	const button = target.closest<HTMLButtonElement>('.gps-order-button');
	const row = button?.closest<HTMLElement>('.gps-info-item');
	const item = settings.gpsInfoOrder.find((candidate) => candidate === row?.dataset.gpsInfo);
	if (!button || !item) return;
	const index = settings.gpsInfoOrder.indexOf(item);
	const offset = button.dataset.direction === 'up' ? -1 : 1;
	const destination = index + offset;
	if (destination < 0 || destination >= settings.gpsInfoOrder.length) return;
	[settings.gpsInfoOrder[index], settings.gpsInfoOrder[destination]] = [
		settings.gpsInfoOrder[destination],
		settings.gpsInfoOrder[index],
	];
	renderGpsInfoOrder();
	saveSettings(settings);
	updateOverlayPreviews();
});

const togglePreviewFullscreen = async (block: HTMLElement): Promise<void> => {
	if (document.fullscreenElement === block) {
		await document.exitFullscreen();
		return;
	}
	await block.requestFullscreen();
};

const updateFullscreenButtons = () => {
	for (const [button, block] of [
		[ui.overlayPreviewFullscreen, ui.overlayPreviewBlock],
		[ui.playerFullscreen, ui.playerBlock],
	] as const) {
		const active = document.fullscreenElement === block;
		setIconLabel(button, active ? 'minimize' : 'maximize', active ? 'Exit full screen' : 'Full screen');
	}
};

const bindFullscreenPreview = (
	block: HTMLElement,
	canvas: HTMLCanvasElement,
	button: HTMLButtonElement,
) => {
	const toggle = () => {
		void togglePreviewFullscreen(block).catch((error) => {
			addLog(`Could not open full-screen preview: ${error instanceof Error ? error.message : String(error)}`, 'warn');
		});
	};
	button.addEventListener('click', toggle);
	canvas.addEventListener('click', toggle);
};

if (document.fullscreenEnabled) {
	bindFullscreenPreview(ui.overlayPreviewBlock, ui.overlayPreview, ui.overlayPreviewFullscreen);
	ui.playerFullscreen.addEventListener('click', () => {
		void togglePreviewFullscreen(ui.playerBlock).catch((error) => {
			addLog(`Could not open full-screen preview: ${error instanceof Error ? error.message : String(error)}`, 'warn');
		});
	});
	document.addEventListener('fullscreenchange', updateFullscreenButtons);
} else {
	ui.overlayPreviewFullscreen.disabled = true;
	ui.overlayPreview.style.cursor = 'default';
	ui.playerFullscreen.disabled = true;
}

ui.gpsFile.addEventListener('change', () => {
	const file = ui.gpsFile.files?.[0];
	if (!file) return;
	const token = ++gpsFileToken;
	ui.gpsStatus.textContent = `Reading ${file.name}…`;
	void parseGpsFile(file)
		.then((track) => {
			if (token !== gpsFileToken) return;
			gpsTrack = track;
			ui.gpsStatus.textContent = `${track.name} · ${track.points.length} points${track.points[0].timestamp === null ? ' · untimed' : ' · timestamped'}`;
			ui.gpsClear.classList.remove('hidden');
			addLog(`GPS track loaded: ${track.points.length} points from "${track.name}".`, 'ok');
			render();
		})
		.catch((error) => {
			if (token !== gpsFileToken) return;
			gpsTrack = null;
			ui.gpsFile.value = '';
			ui.gpsClear.classList.add('hidden');
			const message = error instanceof Error ? error.message : String(error);
			ui.gpsStatus.textContent = `Could not read GPS data: ${message}`;
			addLog(`GPS file rejected: ${message}`, 'error');
			render();
		});
});

ui.gpsClear.addEventListener('click', () => {
	gpsFileToken++;
	gpsTrack = null;
	ui.gpsFile.value = '';
	ui.gpsStatus.textContent = 'GPX, KML, GeoJSON or CSV';
	ui.gpsClear.classList.add('hidden');
	addLog('GPS mini map removed.');
	render();
});

ui.stampAll.addEventListener('click', () => {
	const all = settings.stampShowTime && settings.stampShowLocation && settings.stampShowWeather;
	ui.stampTime.checked = !all;
	ui.stampLocation.checked = !all;
	ui.stampWeather.checked = !all;
	readSettingsFromForm();
	render();
});

ui.titleColor.addEventListener('input', () => {
	ui.titleColorHex.value = ui.titleColor.value.toUpperCase();
	readSettingsFromForm();
	updateOverlayPreviews();
});

ui.titleColorHex.addEventListener('change', () => {
	const value = ui.titleColorHex.value.trim();
	if (/^#[0-9a-f]{6}$/i.test(value)) {
		ui.titleColor.value = value;
		readSettingsFromForm();
		updateOverlayPreviews();
	} else {
		ui.titleColorHex.value = ui.titleColor.value.toUpperCase();
	}
});

ui.sortKey.addEventListener('change', () => {
	// Manual order starts from whatever order was on screen, so a sort can be fine-tuned by hand.
	const previousOrder = sortedEntries().map((entry) => entry.path);
	readSettingsFromForm();
	if (settings.sortKey === 'manual') manualOrder = previousOrder;
	updateSortButton();
	render();
});

ui.clipRows.addEventListener('dragstart', (event) => {
	const row = (event.target as Element | null)?.closest?.<HTMLTableRowElement>('tr[data-id]');
	if (!row || merging || settings.sortKey !== 'manual') {
		event.preventDefault();
		return;
	}
	draggedClipId = row.dataset.id ?? null;
	row.classList.add('dragging');
	if (event.dataTransfer) {
		event.dataTransfer.effectAllowed = 'move';
		event.dataTransfer.setData('text/plain', draggedClipId ?? '');
	}
});

ui.clipRows.addEventListener('dragover', (event) => {
	if (!draggedClipId) return;
	const row = (event.target as Element | null)?.closest?.<HTMLTableRowElement>('tr[data-id]');
	if (!row) return;
	event.preventDefault();
	if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
	const bounds = row.getBoundingClientRect();
	const after = event.clientY > bounds.top + bounds.height / 2;
	for (const marked of ui.clipRows.querySelectorAll('.drop-before, .drop-after')) {
		if (marked !== row) marked.classList.remove('drop-before', 'drop-after');
	}
	row.classList.toggle('drop-after', after);
	row.classList.toggle('drop-before', !after);
});

ui.clipRows.addEventListener('drop', (event) => {
	if (!draggedClipId) return;
	const row = (event.target as Element | null)?.closest?.<HTMLTableRowElement>('tr[data-id]');
	event.preventDefault();
	const dragged = draggedClipId;
	draggedClipId = null;
	clearDropMarkers();
	if (!row || row.dataset.id === dragged) return;
	const list = sortedEntries();
	const from = list.findIndex((entry) => entry.id === dragged);
	let to = list.findIndex((entry) => entry.id === row.dataset.id);
	if (from < 0 || to < 0) return;
	const bounds = row.getBoundingClientRect();
	if (event.clientY > bounds.top + bounds.height / 2) to++;
	// Removing the dragged row first shifts every later index up by one.
	if (from < to) to--;
	moveClip(dragged, to);
});

ui.clipRows.addEventListener('dragend', () => {
	draggedClipId = null;
	clearDropMarkers();
});

ui.sortDir.addEventListener('click', () => {
	settings.sortDirection = settings.sortDirection === 'asc' ? 'desc' : ('asc' as SortDirection);
	updateSortButton();
	saveSettings(settings);
	render();
});

ui.selectAll.addEventListener('click', () => {
	for (const entry of entries) if (entry.probe?.ok) entry.included = true;
	render();
});

ui.selectNone.addEventListener('click', () => {
	for (const entry of entries) entry.included = false;
	render();
});

ui.start.addEventListener('click', () => void startMerge());
ui.faceBlur.addEventListener('change', () => void keepFaceDetectorOffline());

ui.cancel.addEventListener('click', () => {
	ui.cancel.disabled = true;
	send({ type: 'cancel' });
	addLog('Cancel requested…', 'warn');
});

window.addEventListener('beforeunload', (event) => {
	if (merging) {
		event.preventDefault();
		event.returnValue = '';
	}
});

// ---------------------------------------------------------------------------
// Capability + offline status
// ---------------------------------------------------------------------------

const reportCapabilities = () => {
	const hasCodecs = typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
	const hasFs = typeof window.showDirectoryPicker === 'function';
	if (!hasCodecs) {
		ui.supportBadge.textContent = 'WebCodecs missing';
		ui.supportBadge.className = 'pill pill-bad';
		ui.start.disabled = true;
		addLog('This browser has no WebCodecs support. Use Chrome, Edge or another Chromium browser.', 'error');
	} else if (!hasFs) {
		ui.supportBadge.textContent = 'No folder access';
		ui.supportBadge.className = 'pill pill-warn';
		ui.fallbackWrap.classList.remove('hidden');
		addLog('The File System Access API is unavailable, so folder picking uses the fallback input and the result is downloaded.', 'warn');
	} else {
		// Everything is supported — no need to advertise capabilities in the UI.
		ui.supportBadge.textContent = '';
		ui.supportBadge.className = 'pill pill-muted hidden';
	}

	if (!hasCodecs) return;
	void detectHardware().then((profile) => {
		addLog(`Detected ${describeHardware(profile)}.`);
		if (profile.discrete) {
			addLog('A dedicated GPU was found; decoding, compositing and encoding will run in parallel on it.', 'ok');
		}
	});
};

/**
 * The face detector is too large to be cached for every visitor. Once face privacy is switched on
 * it is fetched through the service worker, which keeps it, so the merge also works offline.
 */
const keepFaceDetectorOffline = async () => {
	if (settings.faceBlur === 'off' || !navigator.serviceWorker?.controller) return;
	try {
		for (const url of FACE_DETECTOR_FILES) {
			if (await caches.match(url, { ignoreVary: true })) continue;
			await (await fetch(url)).arrayBuffer();
		}
	} catch {
		/* Offline or interrupted: the merge fetches whatever is missing, or reports that it cannot. */
	}
};

type PrecacheProgress = {
	type: 'precache-progress';
	version: string;
	state: 'idle' | 'caching' | 'ready' | 'incomplete';
	done: number;
	total: number;
	failed: string[];
};

const setOfflineBadge = (text: string, variant: 'ok' | 'warn' | 'bad' | 'muted', title: string) => {
	ui.offlineBadge.textContent = text;
	ui.offlineBadge.className = `pill pill-${variant}`;
	ui.offlineBadge.title = title;
};

/** Asks a worker what is cached. It answers from the cache itself and repairs what is missing. */
const requestPrecacheStatus = (worker: ServiceWorker) =>
	new Promise<PrecacheProgress | null>((resolve) => {
		const channel = new MessageChannel();
		const timer = setTimeout(() => resolve(null), 10_000);
		channel.port1.onmessage = (event) => {
			clearTimeout(timer);
			resolve((event.data as PrecacheProgress | undefined) ?? null);
		};
		worker.postMessage({ type: 'precache-status' }, [channel.port2]);
	});

/** Pauses before an incomplete offline copy is repaired again; the last one repeats. */
const OFFLINE_RETRY_MS = [15_000, 60_000, 300_000];

/** Resolves once the registration has an active worker, or `failed` if install gave up. */
const waitForActivation = (registration: ServiceWorkerRegistration) =>
	new Promise<'active' | 'failed'>((resolve) => {
		if (registration.active) {
			resolve('active');
			return;
		}
		const worker = registration.installing ?? registration.waiting;
		if (!worker) {
			void navigator.serviceWorker.ready.then(() => resolve('active'));
			return;
		}
		const onChange = () => {
			if (worker.state === 'activated') {
				worker.removeEventListener('statechange', onChange);
				resolve('active');
			} else if (worker.state === 'redundant') {
				worker.removeEventListener('statechange', onChange);
				resolve('failed');
			}
		};
		worker.addEventListener('statechange', onChange);
		onChange();
	});

const registerServiceWorker = async () => {
	if (!('serviceWorker' in navigator)) {
		setOfflineBadge('Offline: unavailable', 'warn', 'This browser has no service worker support.');
		return;
	}
	if (import.meta.env.DEV) {
		setOfflineBadge('Offline: dev mode', 'muted', 'Offline caching is disabled during development.');
		return;
	}

	setOfflineBadge('Offline: caching…', 'muted', 'Downloading the app so it keeps working without a network.');

	let registration: ServiceWorkerRegistration | null = null;
	let readyVersion = '';
	let loggedFailures = false;
	let retries = 0;
	let retryTimer = 0;
	/** A new version that was already waiting to take over at the previous check. */
	let stalled: ServiceWorker | null = null;

	const applyStatus = (data: PrecacheProgress) => {
		if (data.state === 'caching') {
			// A late progress message must not drag the badge back once that version is ready.
			if (data.version === readyVersion) return;
			const percent = data.total > 0 ? Math.floor((data.done / data.total) * 100) : 0;
			setOfflineBadge(
				`Offline: caching ${percent}%`,
				'muted',
				`Cached ${data.done} of ${data.total} files for offline use.`,
			);
			return;
		}
		if (data.state === 'ready') {
			readyVersion = data.version;
			retries = 0;
			clearTimeout(retryTimer);
			setOfflineBadge('Offline: ready', 'ok', `All ${data.total} files are cached. The app runs without a network.`);
			return;
		}
		if (data.state === 'incomplete') {
			// A new version is still on its way and repairs itself once it has taken over; the outgoing one
			// may miss files the server no longer has. Neither says anything about the final state.
			if (registration?.installing || registration?.waiting) {
				checkLater(OFFLINE_RETRY_MS[0]);
				return;
			}
			checkLater(OFFLINE_RETRY_MS[Math.min(retries++, OFFLINE_RETRY_MS.length - 1)]);
			const names = data.failed.map((url) => url.replace(/^\.\//, ''));
			setOfflineBadge(
				`Offline: incomplete (${data.failed.length})`,
				'warn',
				`These files could not be cached yet: ${names.join(', ')}. This is retried automatically.`,
			);
			if (!loggedFailures) {
				loggedFailures = true;
				addLog(
					`Offline caching finished with ${data.failed.length} of ${data.total} file(s) unavailable: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''}. It is retried automatically; if this stays, check file permissions on the deployment.`,
					'warn',
				);
			}
		}
	};

	/**
	 * The worker is the only one who knows which files belong to its version. The page must not judge
	 * that by its own script tags: a proxy such as Cloudflare adds scripts that are never cached.
	 */
	const check = async () => {
		const worker = registration?.active;
		if (!registration || !worker) return;
		if (registration.installing || registration.waiting) {
			// Never message the outgoing version: an event that reaches it during the handover can leave
			// Chrome stuck between the two, with every reload hanging. The new one reports by itself, and
			// is only nudged when it is still waiting long after it was ready.
			if (registration.waiting && registration.waiting === stalled) stalled.postMessage({ type: 'take-over' });
			stalled = registration.waiting;
			checkLater(OFFLINE_RETRY_MS[0]);
			return;
		}
		stalled = null;
		const reported = await requestPrecacheStatus(worker);
		if (worker !== registration?.active) return;
		if (reported?.type === 'precache-progress' && reported.state !== 'idle') {
			applyStatus(reported);
			return;
		}
		// No answer, or a worker from before it could check its cache: move on to the current one.
		checkLater(OFFLINE_RETRY_MS[0]);
		await registration.update().catch(() => undefined);
	};

	const checkLater = (delayMs: number) => {
		clearTimeout(retryTimer);
		retryTimer = window.setTimeout(() => void check(), delayMs);
	};

	navigator.serviceWorker.addEventListener('message', (event) => {
		const data = event.data as PrecacheProgress | undefined;
		if (!data || data.type !== 'precache-progress') return;
		applyStatus(data);
	});
	// A new version has taken over, possibly after its last progress message was missed.
	navigator.serviceWorker.addEventListener('controllerchange', () => void check());
	window.addEventListener('online', () => void check());

	try {
		// The worker lives at the site root so its scope covers the landing page, sign-in and the app.
		// updateViaCache 'none' makes every update check fetch sw.js from the server, never a cache.
		registration = await navigator.serviceWorker.register('../sw.js', { scope: '../', updateViaCache: 'none' });
		if ((await waitForActivation(registration)) === 'failed') {
			setOfflineBadge('Offline: failed', 'warn', 'The service worker could not be installed.');
			addLog('The offline service worker failed to install, so the app will need the server on every load.', 'warn');
			return;
		}
		void keepFaceDetectorOffline();
		// `register` only resolves once a running update is installed, which is when the handover
		// starts. If that update has already reported, there is nothing left to ask.
		if (!readyVersion) await check();
	} catch {
		setOfflineBadge('Offline: unavailable', 'warn', 'The service worker could not be registered.');
	}
};

applyTheme();
applySettingsToForm();
render();
reportCapabilities();
void registerServiceWorker();
void cleanupTemporaryOutputs();
void initShell({
	isBusy: () => merging || starting,
	hasWork: () => entries.length > 0 || gpsTrack !== null,
	log: addLog,
});

/**
 * Small hook used by the automated browser test (and handy for debugging):
 * it feeds in-memory files through the exact same code path as the folder picker.
 */
(window as unknown as { autoVideoFusion: unknown }).autoVideoFusion = {
	addFiles: (files: File[]) => {
		directoryHandle = null;
		directoryLabel = 'test files';
		addFiles(files.map((file) => ({ file, path: file.name })));
	},
	applySettings: (patch: Partial<AppSettings>) => {
		Object.assign(settings, patch);
		applyTheme();
		applySettingsToForm();
		saveSettings(settings);
		render();
	},
	start: () => startMerge(),
	state: () => ({
		merging,
		entries: entries.map((entry) => ({
			path: entry.path,
			status: entry.status,
			note: entry.note,
			hasThumbnail: Boolean(entry.thumbnailUrl),
			voice: entry.voice,
			stamp: stampLookups.get(entry.id)?.info ?? null,
			// The thumbnail Blob is dropped so the state stays structured-clone friendly for tests.
			probe: entry.probe ? { ...entry.probe, thumbnail: null } : null,
		})),
	}),
};
