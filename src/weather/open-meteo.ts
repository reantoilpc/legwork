import * as z from "zod";
import type {
	DailyObservation,
	DailyQuery,
	DailySeries,
	WeatherSource,
} from "./source.js";

const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
const HISTORY_VARIABLES = [
	"temperature_2m_max",
	"temperature_2m_min",
	"precipitation_sum",
] as const;
// 歷史資料（archive）沒有降雨機率
const FORECAST_VARIABLES = [
	...HISTORY_VARIABLES,
	"precipitation_probability_max",
] as const;

const Values = z.array(z.number().nullable());

const DailyResponse = z
	.object({
		daily: z.object({
			time: z.array(z.iso.date()),
			temperature_2m_max: Values,
			temperature_2m_min: Values,
			precipitation_sum: Values,
			precipitation_probability_max: Values.optional(),
		}),
	})
	.refine(({ daily }) =>
		Object.values(daily).every(
			(values) => values === undefined || values.length === daily.time.length,
		),
	);

const ErrorResponse = z.object({ reason: z.string() });

export interface OpenMeteoOptions {
	fetch?: typeof globalThis.fetch;
	now?: () => Date;
}

/** Open-Meteo（免 key、限非商業用途）的預報與歷史資料來源。 */
export function createOpenMeteoSource({
	fetch = globalThis.fetch,
	now = () => new Date(),
}: OpenMeteoOptions = {}): WeatherSource {
	async function fetchDaily(
		baseUrl: string,
		variables: readonly string[],
		query: DailyQuery,
	): Promise<DailySeries> {
		const params = new URLSearchParams({
			latitude: String(query.latitude),
			longitude: String(query.longitude),
			timezone: query.timeZone,
			start_date: query.startDate,
			end_date: query.endDate,
			daily: variables.join(","),
		});
		const url = `${baseUrl}?${params}`;
		const retrievedAt = now().toISOString();
		const response = await fetch(url);
		const body: unknown = await response.json().catch(() => undefined);
		if (!response.ok) {
			const error = ErrorResponse.safeParse(body);
			const reason = error.success ? error.data.reason : response.statusText;
			throw new Error(`Open-Meteo HTTP ${response.status}：${reason}`);
		}
		const parsed = DailyResponse.safeParse(body);
		if (!parsed.success) {
			throw new Error(`Open-Meteo 回應格式不符：${url}`);
		}
		return {
			days: toObservations(parsed.data.daily),
			source: { url, retrievedAt },
		};
	}

	return {
		forecast: (query) => fetchDaily(FORECAST_URL, FORECAST_VARIABLES, query),
		history: (query) => fetchDaily(ARCHIVE_URL, HISTORY_VARIABLES, query),
	};
}

function toObservations(
	daily: z.infer<typeof DailyResponse>["daily"],
): DailyObservation[] {
	return daily.time.map((date, i) => ({
		date,
		tempHighC: daily.temperature_2m_max[i] ?? null,
		tempLowC: daily.temperature_2m_min[i] ?? null,
		precipitationMm: daily.precipitation_sum[i] ?? null,
		...(daily.precipitation_probability_max && {
			precipitationProbabilityPct:
				daily.precipitation_probability_max[i] ?? null,
		}),
	}));
}
