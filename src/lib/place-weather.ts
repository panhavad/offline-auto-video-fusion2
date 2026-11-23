/**
 * Online lookups for the info stamp: the place name for a coordinate (OpenStreetMap Nominatim) and
 * the weather + time zone at a coordinate and hour (Open-Meteo). Neither service needs an account.
 *
 * Only the coordinates and the hour leave the device - never a video or its sound. Results are
 * cached in local storage, so a folder that was looked up once renders the same stamp offline.
 */
import type { GeoPoint, WeatherInfo } from '../types';

const CACHE_KEY = 'auto-video-fusion:stamp-lookups:v1';
const CACHE_LIMIT = 600;
const REQUEST_TIMEOUT_MS = 12_000;
/** Nominatim's usage policy allows at most one request per second. */
const NOMINATIM_SPACING_MS = 1100;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface WeatherLookup {
	timeZone: string | null;
	weather: WeatherInfo | null;
}

interface LookupCache {
	places: Record<string, string>;
	weather: Record<string, WeatherLookup>;
}

let cache: LookupCache | null = null;

const loadCache = (): LookupCache => {
	if (cache) return cache;
	try {
		const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Partial<LookupCache> | null;
		cache = { places: parsed?.places ?? {}, weather: parsed?.weather ?? {} };
	} catch {
		cache = { places: {}, weather: {} };
	}
	return cache;
};

const trim = <T>(record: Record<string, T>) => {
	const keys = Object.keys(record);
	for (const key of keys.slice(0, Math.max(0, keys.length - CACHE_LIMIT))) delete record[key];
};

const saveCache = () => {
	if (!cache) return;
	trim(cache.places);
	trim(cache.weather);
	try {
		localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
	} catch {
		/* storage full or unavailable - lookups simply are not remembered */
	}
};

/** ~100 m: close enough to share a place name. */
const placeKey = (point: GeoPoint) => `${point.latitude.toFixed(3)},${point.longitude.toFixed(3)}`;
/** ~1 km and one hour: the resolution of the weather data itself. */
const weatherKey = (point: GeoPoint, time: number) =>
	`${point.latitude.toFixed(2)},${point.longitude.toFixed(2)}@${Math.round(time / HOUR_MS)}`;

const fetchJson = async (url: string): Promise<unknown> => {
	const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return response.json();
};

let nominatimChain: Promise<unknown> = Promise.resolve();
let lastNominatimAt = 0;

interface NominatimAddress {
	[field: string]: string | undefined;
}

/**
 * "Sangkat Boeng Keng Kang Ti Muoy, Phnom Penh, Cambodia": the most local named place (a landmark,
 * street or neighbourhood), the city - or the province when the city is one, as with Phnom Penh -
 * and the country.
 */
const composePlace = (data: { name?: string; address?: NominatimAddress }): string | null => {
	const address = data.address ?? {};
	const local =
		data.name ||
		address.suburb ||
		address.neighbourhood ||
		address.quarter ||
		address.village ||
		address.hamlet ||
		address.city_district ||
		address.road;
	const region = address.city ?? address.state ?? address.town ?? address.municipality ?? address.county;
	const parts: string[] = [];
	for (const part of [local, region, address.country]) {
		if (part && !parts.includes(part)) parts.push(part);
	}
	return parts.length > 0 ? parts.join(', ') : null;
};

/**
 * Place name for a coordinate, or null when it cannot be looked up (offline, rate limited, open
 * sea). Failures are not cached, so they are retried on the next lookup.
 */
export const lookupPlace = async (point: GeoPoint): Promise<string | null> => {
	const store = loadCache();
	const key = placeKey(point);
	if (key in store.places) return store.places[key];

	const run = async (): Promise<string | null> => {
		const wait = lastNominatimAt + NOMINATIM_SPACING_MS - Date.now();
		if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
		lastNominatimAt = Date.now();
		const language = typeof navigator !== 'undefined' ? navigator.language : 'en';
		const data = (await fetchJson(
			'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1' +
				`&lat=${point.latitude.toFixed(6)}&lon=${point.longitude.toFixed(6)}&accept-language=${encodeURIComponent(language)}`,
		)) as { name?: string; address?: NominatimAddress; error?: string };
		if (data.error) return null;
		const place = composePlace(data);
		if (place) {
			store.places[key] = place;
			saveCache();
		}
		return place;
	};

	const result = nominatimChain.then(run, run);
	nominatimChain = result.catch(() => undefined);
	try {
		return await result;
	} catch {
		return null;
	}
};

interface OpenMeteoResponse {
	timezone?: string;
	utc_offset_seconds?: number;
	error?: boolean;
	hourly?: {
		time: string[];
		temperature_2m?: (number | null)[];
		relative_humidity_2m?: (number | null)[];
		weather_code?: (number | null)[];
		wind_speed_10m?: (number | null)[];
	};
}

const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Picks the hourly reading closest to `time`. */
const nearestHour = (data: OpenMeteoResponse, time: number): WeatherInfo | null => {
	const hourly = data.hourly;
	if (!hourly) return null;
	const offset = (data.utc_offset_seconds ?? 0) * 1000;
	let best: WeatherInfo | null = null;
	let bestDistance = Infinity;
	hourly.time.forEach((local, index) => {
		const temperature = hourly.temperature_2m?.[index];
		const code = hourly.weather_code?.[index];
		if (typeof temperature !== 'number' || typeof code !== 'number') return;
		// Hourly times come in the place's local time; turning them back into UTC lines them up
		// with the recording time.
		const utc = Date.parse(`${local}:00Z`) - offset;
		const distance = Math.abs(utc - time);
		if (distance >= bestDistance) return;
		bestDistance = distance;
		best = {
			temperature,
			code,
			humidity: hourly.relative_humidity_2m?.[index] ?? null,
			windSpeed: hourly.wind_speed_10m?.[index] ?? null,
		};
	});
	return bestDistance <= 2 * HOUR_MS ? best : null;
};

/**
 * Weather at the place and hour of a recording, plus the place's time zone. Recent days come from
 * the forecast model, older ones from the reanalysis archive; each is tried as the other's fallback.
 * Returns null when nothing could be looked up.
 */
export const lookupWeather = async (point: GeoPoint, time: number): Promise<WeatherLookup | null> => {
	const store = loadCache();
	const key = weatherKey(point, time);
	if (key in store.weather) return store.weather[key];

	const query =
		`latitude=${point.latitude.toFixed(4)}&longitude=${point.longitude.toFixed(4)}` +
		'&hourly=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto' +
		`&start_date=${isoDate(time - DAY_MS)}&end_date=${isoDate(time + DAY_MS)}`;
	const forecast = `https://api.open-meteo.com/v1/forecast?${query}`;
	const archive = `https://archive-api.open-meteo.com/v1/archive?${query}`;
	const ageDays = (Date.now() - time) / DAY_MS;
	const sources = ageDays > 60 ? [archive, forecast] : [forecast, archive];

	let timeZone: string | null = null;
	for (const url of sources) {
		try {
			const data = (await fetchJson(url)) as OpenMeteoResponse;
			if (data.error) continue;
			timeZone ??= data.timezone ?? null;
			const weather = nearestHour(data, time);
			if (!weather) continue;
			const result: WeatherLookup = { timeZone, weather };
			store.weather[key] = result;
			saveCache();
			return result;
		} catch {
			/* try the other source */
		}
	}
	return timeZone ? { timeZone, weather: null } : null;
};
