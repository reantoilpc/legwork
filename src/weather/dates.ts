const DAY_MS = 86_400_000;

/** 某個時間點在指定時區的日期（YYYY-MM-DD）。 */
export function dateIn(timeZone: string, instant: Date): string {
	// en-CA 的日期格式就是 YYYY-MM-DD
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(instant);
}

export function addDays(date: string, days: number): string {
	return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
		.toISOString()
		.slice(0, 10);
}

/** 同一個月日換到另一年；2 月 29 日在平年改用 2 月 28 日。 */
export function sameDayInYear(date: string, year: number): string {
	const monthDay = date.slice(5);
	const candidate = `${String(year).padStart(4, "0")}-${monthDay}`;
	if (monthDay === "02-29" && !isLeapYear(year)) {
		return `${String(year).padStart(4, "0")}-02-28`;
	}
	return candidate;
}

function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}
