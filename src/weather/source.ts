/** 一個地點、一段日期（目的地當地日期，含頭尾）的每日天氣查詢。 */
export interface DailyQuery {
	latitude: number;
	longitude: number;
	timeZone: string;
	startDate: string;
	endDate: string;
}

/** 來源缺值時為 null（Open-Meteo 對沒有資料的日子回傳 null）。 */
export interface DailyObservation {
	date: string;
	tempHighC: number | null;
	tempLowC: number | null;
	precipitationMm: number | null;
	precipitationProbabilityPct?: number | null;
}

export interface DailySeries {
	days: DailyObservation[];
	/** 實際查詢的網址與擷取時間，寫進 weather.source。 */
	source: { url: string; retrievedAt: string };
}

/** 天氣來源；網路錯誤或回應格式不符時要丟出例外。 */
export interface WeatherSource {
	forecast(query: DailyQuery): Promise<DailySeries>;
	history(query: DailyQuery): Promise<DailySeries>;
}
