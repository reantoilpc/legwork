import { describe, expect, it } from "vitest";
import { createOpenMeteoSource } from "./open-meteo.js";
import type { DailyQuery } from "./source.js";

const query: DailyQuery = {
	latitude: 35.6812,
	longitude: 139.7671,
	timeZone: "Asia/Tokyo",
	startDate: "2027-03-28",
	endDate: "2027-03-29",
};

const now = () => new Date("2027-03-20T06:00:00+09:00");

function fakeFetch(status: number, body: unknown) {
	const requested: string[] = [];
	const fetch = async (url: string | URL | Request) => {
		requested.push(String(url));
		return new Response(JSON.stringify(body), { status });
	};
	return { fetch, requested };
}

describe("createOpenMeteoSource", () => {
	it("預報查詢 forecast API 的每日最高溫、最低溫、降雨量與降雨機率，並記下網址與擷取時間", async () => {
		const { fetch, requested } = fakeFetch(200, {
			daily: {
				time: ["2027-03-28", "2027-03-29"],
				temperature_2m_max: [18.2, null],
				temperature_2m_min: [9.1, 8],
				precipitation_sum: [0, 3.4],
				precipitation_probability_max: [10, 80],
			},
		});
		const source = createOpenMeteoSource({ fetch, now });

		const series = await source.forecast(query);

		expect(requested).toEqual([
			"https://api.open-meteo.com/v1/forecast?latitude=35.6812&longitude=139.7671&timezone=Asia%2FTokyo&start_date=2027-03-28&end_date=2027-03-29&daily=temperature_2m_max%2Ctemperature_2m_min%2Cprecipitation_sum%2Cprecipitation_probability_max",
		]);
		expect(series).toEqual({
			days: [
				{
					date: "2027-03-28",
					tempHighC: 18.2,
					tempLowC: 9.1,
					precipitationMm: 0,
					precipitationProbabilityPct: 10,
				},
				{
					date: "2027-03-29",
					tempHighC: null,
					tempLowC: 8,
					precipitationMm: 3.4,
					precipitationProbabilityPct: 80,
				},
			],
			source: { url: requested[0], retrievedAt: "2027-03-19T21:00:00.000Z" },
		});
	});

	it("歷史資料查詢 archive API，不含降雨機率", async () => {
		const { fetch, requested } = fakeFetch(200, {
			daily: {
				time: ["2026-03-28"],
				temperature_2m_max: [16],
				temperature_2m_min: [7],
				precipitation_sum: [1.2],
			},
		});
		const source = createOpenMeteoSource({ fetch, now });

		const series = await source.history({
			...query,
			startDate: "2017-03-28",
			endDate: "2026-03-28",
		});

		expect(requested).toEqual([
			"https://archive-api.open-meteo.com/v1/archive?latitude=35.6812&longitude=139.7671&timezone=Asia%2FTokyo&start_date=2017-03-28&end_date=2026-03-28&daily=temperature_2m_max%2Ctemperature_2m_min%2Cprecipitation_sum",
		]);
		expect(series.days).toEqual([
			{ date: "2026-03-28", tempHighC: 16, tempLowC: 7, precipitationMm: 1.2 },
		]);
	});

	it("API 回傳錯誤時丟出含原因的例外", async () => {
		const { fetch } = fakeFetch(400, {
			error: true,
			reason: "Parameter 'start_date' is out of allowed range",
		});
		const source = createOpenMeteoSource({ fetch, now });

		await expect(source.forecast(query)).rejects.toThrow(
			"Open-Meteo HTTP 400：Parameter 'start_date' is out of allowed range",
		);
	});

	it("回應格式不符時丟出例外", async () => {
		const { fetch } = fakeFetch(200, {
			daily: {
				time: ["2027-03-28", "2027-03-29"],
				temperature_2m_max: [18],
				temperature_2m_min: [9, 8],
				precipitation_sum: [0, 1],
				precipitation_probability_max: [10, 20],
			},
		});
		const source = createOpenMeteoSource({ fetch, now });

		await expect(source.forecast(query)).rejects.toThrow(
			"Open-Meteo 回應格式不符",
		);
	});
});
