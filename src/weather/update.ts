import { validate } from "../contracts/index.js";
import type { Itinerary } from "../contracts/itinerary.js";
import { addDays, dateIn, sameDayInYear } from "./dates.js";
import type { DailyObservation, DailySeries, WeatherSource } from "./source.js";

type Weather = NonNullable<Itinerary["days"][number]["weather"]>;

const CLIMATE_YEARS = 10;
// Open-Meteo forecast_days 上限 16，含今天
const FORECAST_DAYS = 16;
// Open-Meteo 歷史資料（ERA5）落後約 5 天，多留兩天緩衝避免取到還沒有資料的日子
const ARCHIVE_DELAY_DAYS = 7;

export interface UpdateWeatherOptions {
	now: Date;
	source: WeatherSource;
}

export interface UpdateWeatherResult {
	/** 沒有任何更新時就是傳入的同一份資料。 */
	itinerary: Itinerary;
	/**
	 * updated：至少一天已更新（沒更新的日子見 problems）；
	 * failed：沒有任何一天更新，全部保留上一次的資料（原因見 problems）；
	 * trip-ended：目的地今天已過結束日，不再更新；
	 * no-coordinates：目的地沒有座標，無法查詢。
	 */
	status: "updated" | "failed" | "trip-ended" | "no-coordinates";
	/** 沒能更新的原因；這些日子保留上一次的資料。 */
	problems: string[];
}

interface DateRange {
	startDate: string;
	endDate: string;
}

type FetchRange = (range: DateRange) => Promise<DailySeries>;

/** 一部分日子的更新結果；沒能更新的日子不在 updates 裡，原因列在 problems。 */
interface PartialUpdate {
	updates: Map<string, Weather>;
	problems: string[];
}

type Fetched =
	| { ok: true; series: DailySeries }
	| { ok: false; problems: string[] };

/**
 * 依目的地的今天決定每一天寫入預報（今天起 FORECAST_DAYS 天內）或近 CLIMATE_YEARS 年同日的氣候平均。
 * 今天以前的日子已經過去，保留最後一次的資料。
 */
export async function updateWeather(
	itinerary: Itinerary,
	{ now, source }: UpdateWeatherOptions,
): Promise<UpdateWeatherResult> {
	const { destination, endDate } = itinerary.trip;
	const today = dateIn(destination.timeZone, now);
	if (today > endDate) {
		return { itinerary, status: "trip-ended", problems: [] };
	}
	const { coordinates } = destination;
	if (!coordinates) {
		return {
			itinerary,
			status: "no-coordinates",
			problems: [
				"目的地沒有座標（trip.destination.coordinates），無法查詢天氣",
			],
		};
	}

	const fetchFrom =
		(kind: keyof WeatherSource): FetchRange =>
		(range) =>
			source[kind]({
				latitude: coordinates.lat,
				longitude: coordinates.lng,
				timeZone: destination.timeZone,
				...range,
			});
	const lastForecastDate = addDays(today, FORECAST_DAYS - 1);
	const dates = itinerary.days.map((day) => day.date);
	const forecast = await forecastWeather(
		dates.filter((date) => date >= today && date <= lastForecastDate),
		fetchFrom("forecast"),
	);
	const climate = await climateWeather(
		dates.filter((date) => date > lastForecastDate),
		addDays(today, -ARCHIVE_DELAY_DAYS),
		fetchFrom("history"),
	);
	const updates = new Map([...forecast.updates, ...climate.updates]);
	const problems = [...forecast.problems, ...climate.problems];
	if (updates.size === 0) return { itinerary, status: "failed", problems };

	const updated: Itinerary = {
		...itinerary,
		days: itinerary.days.map((day) => {
			const weather = updates.get(day.date);
			return weather ? { ...day, weather } : day;
		}),
	};
	const checked = validate("itinerary", updated);
	if (!checked.ok) {
		const paths = checked.issues.map((issue) => issue.path).join("、");
		return {
			itinerary,
			status: "failed",
			problems: [...problems, `更新後的行程資料不合格，未寫入：${paths}`],
		};
	}
	return { itinerary: checked.value, status: "updated", problems };
}

async function forecastWeather(
	dates: string[],
	fetchForecast: FetchRange,
): Promise<PartialUpdate> {
	const fetched = await tryFetch(dates, fetchForecast, "預報");
	if (!fetched.ok) return { updates: new Map(), problems: fetched.problems };
	const { series } = fetched;
	const updates = new Map<string, Weather>();
	const problems: string[] = [];
	const byDate = new Map(series.days.map((day) => [day.date, day]));
	for (const date of dates) {
		const day = byDate.get(date);
		if (day?.tempHighC == null || day.tempLowC == null) {
			problems.push(`${date} 的預報缺少溫度`);
			continue;
		}
		updates.set(date, {
			kind: "forecast",
			tempHighC: day.tempHighC,
			tempLowC: day.tempLowC,
			...optional("precipitationMm", day.precipitationMm),
			...optional(
				"precipitationProbabilityPct",
				day.precipitationProbabilityPct,
			),
			source: series.source,
		});
	}
	return { updates, problems };
}

async function climateWeather(
	dates: string[],
	latestAvailable: string,
	fetchHistory: FetchRange,
): Promise<PartialUpdate> {
	const samplesByDate = new Map(
		dates.map((date) => [
			date,
			climateYears(date, latestAvailable).map((year) =>
				sameDayInYear(date, year),
			),
		]),
	);
	const fetched = await tryFetch(
		[...samplesByDate.values()].flat(),
		fetchHistory,
		"歷年氣候",
	);
	if (!fetched.ok) return { updates: new Map(), problems: fetched.problems };
	const { series } = fetched;
	const updates = new Map<string, Weather>();
	const problems: string[] = [];
	const byDate = new Map(series.days.map((day) => [day.date, day]));
	for (const [date, samples] of samplesByDate) {
		// 只有最高、最低溫都有值的年份才算進平均，summary 的年數才會與溫度一致
		const used = samples.flatMap((sample) => {
			const day = byDate.get(sample);
			return day?.tempHighC != null && day.tempLowC != null ? [day] : [];
		});
		const mean = (field: keyof Omit<DailyObservation, "date">) =>
			average(used.map((observation) => observation[field]));
		const tempHighC = mean("tempHighC");
		const tempLowC = mean("tempLowC");
		if (tempHighC === undefined || tempLowC === undefined) {
			problems.push(`${date} 的歷年氣候缺少溫度`);
			continue;
		}
		const newest = used[0]?.date.slice(0, 4);
		const oldest = used.at(-1)?.date.slice(0, 4);
		updates.set(date, {
			kind: "climate",
			summary: `近 ${used.length} 年（${oldest}–${newest}）同日平均`,
			tempHighC,
			tempLowC,
			...optional("precipitationMm", mean("precipitationMm")),
			source: series.source,
		});
	}
	return { updates, problems };
}

async function tryFetch(
	dates: string[],
	fetchRange: FetchRange,
	label: string,
): Promise<Fetched> {
	if (dates.length === 0) return { ok: false, problems: [] };
	const sorted = [...dates].sort();
	try {
		const series = await fetchRange({
			startDate: sorted[0] as string,
			endDate: sorted.at(-1) as string,
		});
		return { ok: true, series };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { ok: false, problems: [`取得${label}失敗：${reason}`] };
	}
}

/** 最近 CLIMATE_YEARS 個已有歷史資料的年份，由新到舊。 */
function climateYears(date: string, latestAvailable: string): number[] {
	let year = Number(latestAvailable.slice(0, 4));
	if (sameDayInYear(date, year) > latestAvailable) year -= 1;
	return Array.from({ length: CLIMATE_YEARS }, (_, i) => year - i);
}

function average(values: (number | null | undefined)[]): number | undefined {
	const present = values.filter((v): v is number => typeof v === "number");
	if (present.length === 0) return undefined;
	const mean = present.reduce((sum, v) => sum + v, 0) / present.length;
	return Math.round(mean * 10) / 10;
}

function optional<K extends string>(
	key: K,
	value: number | null | undefined,
): Partial<Record<K, number>> {
	return value == null ? {} : ({ [key]: value } as Record<K, number>);
}
