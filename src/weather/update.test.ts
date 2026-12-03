import { describe, expect, it } from "vitest";
import type { Itinerary } from "../contracts/itinerary.js";
import type { DailyQuery, DailySeries, WeatherSource } from "./source.js";
import { updateWeather } from "./update.js";

const TOKYO = { lat: 35.6812, lng: 139.7671 };

function trip(dates: string[]): Itinerary {
	return {
		formatVersion: 0,
		generatedAt: "2026-11-30T12:00:00+08:00",
		trip: {
			title: "東京親子賞櫻",
			destination: {
				name: "東京",
				countryCode: "JP",
				timeZone: "Asia/Tokyo",
				coordinates: TOKYO,
			},
			startDate: dates[0] as string,
			endDate: dates.at(-1) as string,
		},
		practicalInfo: [],
		bookings: [],
		todos: [],
		days: dates.map((date) => ({ date, timeline: [] })),
	};
}

/** 歷史資料：每年同一天的最高溫 = 西元年 − 2000，最低溫 5、降雨 2。 */
function fakeSource(overrides: Partial<WeatherSource> = {}) {
	const queries: { kind: "forecast" | "history"; query: DailyQuery }[] = [];
	const source: WeatherSource = {
		async forecast(query) {
			queries.push({ kind: "forecast", query });
			return series(
				query,
				"https://api.open-meteo.com/v1/forecast?f=1",
				() => ({
					tempHighC: 18,
					tempLowC: 9,
					precipitationMm: 0.4,
					precipitationProbabilityPct: 30,
				}),
			);
		},
		async history(query) {
			queries.push({ kind: "history", query });
			return series(
				query,
				"https://archive-api.open-meteo.com/v1/archive?h=1",
				(date) => ({
					tempHighC: Number(date.slice(0, 4)) - 2000,
					tempLowC: 5,
					precipitationMm: 2,
				}),
			);
		},
		...overrides,
	};
	return { source, queries };
}

function series(
	query: DailyQuery,
	url: string,
	values: (date: string) => Omit<DailySeries["days"][number], "date">,
): DailySeries {
	const days: DailySeries["days"] = [];
	for (
		let date = query.startDate;
		date <= query.endDate;
		date = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
			.toISOString()
			.slice(0, 10)
	) {
		days.push({ date, ...values(date) });
	}
	return { days, source: { url, retrievedAt: "2026-12-02T06:00:00+09:00" } };
}

describe("updateWeather", () => {
	it("離出發超過預報範圍時寫入最近 10 年同一天的氣候平均", async () => {
		const { source } = fakeSource();
		const result = await updateWeather(trip(["2027-03-28"]), {
			now: new Date("2026-12-02T06:00:00+09:00"),
			source,
		});

		expect(result.itinerary.days[0]?.weather).toEqual({
			kind: "climate",
			summary: "近 10 年（2017–2026）同日平均",
			tempHighC: 21.5,
			tempLowC: 5,
			precipitationMm: 2,
			source: {
				url: "https://archive-api.open-meteo.com/v1/archive?h=1",
				retrievedAt: "2026-12-02T06:00:00+09:00",
			},
		});
	});

	it("今天起 16 天內的日子寫入每日預報，之後的日子寫入氣候平均", async () => {
		const { source, queries } = fakeSource();
		const result = await updateWeather(
			trip(["2027-03-28", "2027-04-04", "2027-04-05"]),
			{ now: new Date("2027-03-20T06:00:00+09:00"), source },
		);

		const [first, lastForecast, firstClimate] = result.itinerary.days;
		expect(first?.weather).toEqual({
			kind: "forecast",
			tempHighC: 18,
			tempLowC: 9,
			precipitationMm: 0.4,
			precipitationProbabilityPct: 30,
			source: {
				url: "https://api.open-meteo.com/v1/forecast?f=1",
				retrievedAt: "2026-12-02T06:00:00+09:00",
			},
		});
		expect(lastForecast?.weather?.kind).toBe("forecast");
		expect(firstClimate?.weather?.kind).toBe("climate");
		expect(queries.find((q) => q.kind === "forecast")?.query).toEqual({
			latitude: TOKYO.lat,
			longitude: TOKYO.lng,
			timeZone: "Asia/Tokyo",
			startDate: "2027-03-28",
			endDate: "2027-04-04",
		});
	});

	describe("天氣來源失敗時保留上一次的資料", () => {
		const previous = {
			kind: "climate",
			tempHighC: 15.2,
			tempLowC: 6.8,
			source: {
				url: "https://archive-api.open-meteo.com/v1/archive?old=1",
				retrievedAt: "2026-11-30T06:00:00+09:00",
			},
		} as const;

		function withPrevious(dates: string[]): Itinerary {
			const itinerary = trip(dates);
			return {
				...itinerary,
				days: itinerary.days.map((day) => ({ ...day, weather: previous })),
			};
		}

		it("預報來源丟出例外時，預報範圍內的日子維持原資料並回報原因，其他日子照常更新", async () => {
			const { source } = fakeSource({
				forecast: async () => {
					throw new Error("fetch failed");
				},
			});
			const result = await updateWeather(
				withPrevious(["2027-03-28", "2027-04-10"]),
				{ now: new Date("2027-03-20T06:00:00+09:00"), source },
			);

			expect(result.itinerary.days[0]?.weather).toEqual(previous);
			expect(result.itinerary.days[1]?.weather?.kind).toBe("climate");
			expect(result.status).toBe("updated");
			expect(result.problems).toEqual(["取得預報失敗：fetch failed"]);
		});

		it("預報與歷史來源都失敗、沒有任何一天更新時，回報 failed 並保留原資料", async () => {
			const { source } = fakeSource({
				forecast: async () => {
					throw new Error("fetch failed");
				},
				history: async () => {
					throw new Error("HTTP 500");
				},
			});
			const itinerary = withPrevious(["2027-03-28", "2027-04-10"]);
			const result = await updateWeather(itinerary, {
				now: new Date("2027-03-20T06:00:00+09:00"),
				source,
			});

			expect(result).toEqual({
				itinerary,
				status: "failed",
				problems: ["取得預報失敗：fetch failed", "取得歷年氣候失敗：HTTP 500"],
			});
			expect(result.itinerary).toBe(itinerary);
		});

		it("歷史來源丟出例外時，氣候日子維持原資料並回報原因", async () => {
			const { source } = fakeSource({
				history: async () => {
					throw new Error("HTTP 500");
				},
			});
			const result = await updateWeather(withPrevious(["2027-03-28"]), {
				now: new Date("2026-12-02T06:00:00+09:00"),
				source,
			});

			expect(result.itinerary.days[0]?.weather).toEqual(previous);
			expect(result.problems).toEqual(["取得歷年氣候失敗：HTTP 500"]);
		});

		it("某天的預報缺溫度時，那天維持原資料並回報", async () => {
			const { source } = fakeSource({
				forecast: async (query) =>
					series(query, "https://api.open-meteo.com/v1/forecast?f=1", () => ({
						tempHighC: null,
						tempLowC: 9,
						precipitationMm: null,
						precipitationProbabilityPct: null,
					})),
			});
			const result = await updateWeather(withPrevious(["2027-03-28"]), {
				now: new Date("2027-03-20T06:00:00+09:00"),
				source,
			});

			expect(result.itinerary.days[0]?.weather).toEqual(previous);
			expect(result.problems).toEqual(["2027-03-28 的預報缺少溫度"]);
		});

		it("缺降雨資料但有溫度時，照常寫入並省略降雨欄位", async () => {
			const { source } = fakeSource({
				forecast: async (query) =>
					series(query, "https://api.open-meteo.com/v1/forecast?f=1", () => ({
						tempHighC: 18,
						tempLowC: 9,
						precipitationMm: null,
						precipitationProbabilityPct: null,
					})),
			});
			const result = await updateWeather(withPrevious(["2027-03-28"]), {
				now: new Date("2027-03-20T06:00:00+09:00"),
				source,
			});

			expect(result.itinerary.days[0]?.weather).toEqual({
				kind: "forecast",
				tempHighC: 18,
				tempLowC: 9,
				source: {
					url: "https://api.open-meteo.com/v1/forecast?f=1",
					retrievedAt: "2026-12-02T06:00:00+09:00",
				},
			});
			expect(result.problems).toEqual([]);
		});

		it("歷年資料全部缺值時，那天維持原資料並回報", async () => {
			const { source } = fakeSource({
				history: async (query) =>
					series(
						query,
						"https://archive-api.open-meteo.com/v1/archive?h=1",
						() => ({
							tempHighC: null,
							tempLowC: null,
							precipitationMm: null,
						}),
					),
			});
			const result = await updateWeather(withPrevious(["2027-03-28"]), {
				now: new Date("2026-12-02T06:00:00+09:00"),
				source,
			});

			expect(result.itinerary.days[0]?.weather).toEqual(previous);
			expect(result.problems).toEqual(["2027-03-28 的歷年氣候缺少溫度"]);
		});

		it("來源回傳的網址不合格時，不寫入並回報欄位", async () => {
			const { source } = fakeSource({
				history: async (query) => ({
					...series(query, "x", () => ({
						tempHighC: 10,
						tempLowC: 5,
						precipitationMm: 1,
					})),
				}),
			});
			const result = await updateWeather(withPrevious(["2027-03-28"]), {
				now: new Date("2026-12-02T06:00:00+09:00"),
				source,
			});

			expect(result.itinerary.days[0]?.weather).toEqual(previous);
			expect(result.status).toBe("failed");
			expect(result.problems).toEqual([
				"更新後的行程資料不合格，未寫入：days.0.weather.source.url",
			]);
		});
	});

	describe("日期以目的地時區計算", () => {
		it("UTC 還是前一天、東京已是隔天時，以東京的今天決定預報範圍", async () => {
			const { source } = fakeSource();
			// UTC 3/12 20:00 = 東京 3/13 05:00；東京起算 16 天涵蓋到 3/28
			const result = await updateWeather(trip(["2027-03-28"]), {
				now: new Date("2027-03-12T20:00:00Z"),
				source,
			});

			expect(result.itinerary.days[0]?.weather?.kind).toBe("forecast");
		});

		it("東京已過結束日（UTC 還在結束日）時不再更新，也不查詢來源", async () => {
			const { source, queries } = fakeSource();
			const itinerary = trip(["2027-03-28", "2027-03-29"]);
			// UTC 3/29 15:30 = 東京 3/30 00:30
			const result = await updateWeather(itinerary, {
				now: new Date("2027-03-29T15:30:00Z"),
				source,
			});

			expect(result).toEqual({ itinerary, status: "trip-ended", problems: [] });
			expect(result.itinerary).toBe(itinerary);
			expect(queries).toEqual([]);
		});
	});

	it("旅途中已經過去的日子保留最後一次的資料，只更新今天以後", async () => {
		const { source, queries } = fakeSource();
		const result = await updateWeather(trip(["2027-03-28", "2027-03-29"]), {
			now: new Date("2027-03-29T08:00:00+09:00"),
			source,
		});

		expect(result.itinerary.days[0]?.weather).toBeUndefined();
		expect(result.itinerary.days[1]?.weather?.kind).toBe("forecast");
		expect(queries.map((q) => q.query.startDate)).toEqual(["2027-03-29"]);
	});

	it("目的地沒有座標時不更新、不查詢，並回報原因", async () => {
		const { source, queries } = fakeSource();
		const itinerary = trip(["2027-03-28"]);
		delete itinerary.trip.destination.coordinates;

		const result = await updateWeather(itinerary, {
			now: new Date("2026-12-02T06:00:00+09:00"),
			source,
		});

		expect(result.status).toBe("no-coordinates");
		expect(result.itinerary).toBe(itinerary);
		expect(result.problems).toEqual([
			"目的地沒有座標（trip.destination.coordinates），無法查詢天氣",
		]);
		expect(queries).toEqual([]);
	});

	it("氣候平均只用已有歷史資料的年份：今年同日還沒過時改用去年起算", async () => {
		const { source, queries } = fakeSource();
		// 東京今天 2027-03-25，3/20 已過但還在歷史資料延遲內，所以 2027 不算
		const result = await updateWeather(trip(["2027-04-20"]), {
			now: new Date("2027-03-25T06:00:00+09:00"),
			source,
		});

		expect(result.itinerary.days[0]?.weather?.summary).toBe(
			"近 10 年（2017–2026）同日平均",
		);
		expect(queries[0]?.query).toMatchObject({
			startDate: "2017-04-20",
			endDate: "2026-04-20",
		});
	});

	it("部分年份缺值時，summary 寫出實際平均的年數與年份範圍", async () => {
		const missing = new Set(["2017", "2019", "2026"]);
		const { source } = fakeSource({
			history: async (query) =>
				series(
					query,
					"https://archive-api.open-meteo.com/v1/archive?h=1",
					(date) => {
						const year = date.slice(0, 4);
						return missing.has(year)
							? { tempHighC: null, tempLowC: null, precipitationMm: null }
							: {
									tempHighC: Number(year) - 2000,
									tempLowC: 5,
									precipitationMm: 2,
								};
					},
				),
		});
		const result = await updateWeather(trip(["2027-03-28"]), {
			now: new Date("2026-12-02T06:00:00+09:00"),
			source,
		});

		// 2018、2020–2025 共 7 年：(18+20+21+22+23+24+25)/7 ≈ 21.9
		expect(result.itinerary.days[0]?.weather).toMatchObject({
			summary: "近 7 年（2018–2025）同日平均",
			tempHighC: 21.9,
			tempLowC: 5,
		});
	});

	it("2 月 29 日在平年以 2 月 28 日計算", async () => {
		const leapYears = new Set(["2020", "2024"]);
		// 只有「閏年的 2/29」與「平年的 2/28」最高溫是 10，取錯日子平均就會偏離
		const isWanted = (date: string) =>
			date.endsWith("02-29") ||
			(date.endsWith("02-28") && !leapYears.has(date.slice(0, 4)));
		const { source } = fakeSource({
			history: async (query) =>
				series(
					query,
					"https://archive-api.open-meteo.com/v1/archive?h=1",
					(date) => ({
						tempHighC: isWanted(date) ? 10 : 99,
						tempLowC: 2,
						precipitationMm: 1,
					}),
				),
		});
		const result = await updateWeather(trip(["2028-02-29"]), {
			now: new Date("2026-12-02T06:00:00+09:00"),
			source,
		});

		expect(result.itinerary.days[0]?.weather).toMatchObject({
			summary: "近 10 年（2017–2026）同日平均",
			tempHighC: 10,
		});
	});
});
