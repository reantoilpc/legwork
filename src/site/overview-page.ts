import type { Itinerary } from "../contracts/itinerary.js";
import { html, type SafeHtml } from "./html.js";
import { layout } from "./layout.js";

type Day = Itinerary["days"][number];
type TimelineEntry = Day["timeline"][number];

/** 首頁：整趟旅行逐日列出時間軸。 */
export function renderOverviewPage(itinerary: Itinerary): string {
	const { trip } = itinerary;
	return layout({
		title: trip.title,
		body: html`<header>
<h1>${trip.title}</h1>
<p>${bilingualName(trip.destination)}・${trip.startDate} ～ ${trip.endDate}</p>
${itinerary.budgetSummary && renderBudgetSummary(itinerary.budgetSummary)}
</header>
<main>
${itinerary.days.map(renderDay)}
</main>`,
	});
}

function renderBudgetSummary(
	summary: NonNullable<Itinerary["budgetSummary"]>,
): SafeHtml {
	const { low, high } = summary;
	const rates =
		low.rateDate === high.rateDate
			? `匯率 ${high.rateDate}`
			: `下限匯率 ${low.rateDate}、上限匯率 ${high.rateDate}`;
	return html`<p class="budget">估計花費 ${low.home.amount}～${high.home.amount} ${high.home.currency}（約 ${low.local.amount}～${high.local.amount} ${high.local.currency}，${rates}，含${summary.includes.join("、")}）</p>
${summary.overrunReason && html`<p class="budget">超支理由：${summary.overrunReason}</p>`}`;
}

function renderDay(day: Day): SafeHtml {
	return html`<section id="day-${day.date}">
<h2>${day.date}${day.title && html` ${day.title}`}</h2>
${
	day.timeline.length > 0
		? html`<ol class="timeline">
${day.timeline.map(renderEntry)}
</ol>`
		: html`<p>這天沒有安排行程。</p>`
}
</section>
`;
}

function renderEntry(entry: TimelineEntry): SafeHtml {
	return html`<li>
<p><span class="time">${timeRange(entry)}</span> ${entry.title}</p>
${entry.titleLocal && html`<p class="local">${entry.titleLocal}</p>`}
${entry.place && html`<p class="place">地點：${bilingualName(entry.place)}</p>`}
${entry.note && html`<p>${entry.note}</p>`}
</li>
`;
}

/** 中文名稱為主，當地原名不同時並列在括號裡。 */
function bilingualName(place: { name: string; nameLocal?: string }): string {
	if (!place.nameLocal || place.nameLocal === place.name) return place.name;
	return `${place.name}（${place.nameLocal}）`;
}

function timeRange(entry: TimelineEntry): string {
	if (entry.end === undefined) return entry.start;
	return `${entry.start}–${entry.endsNextDay ? "隔天 " : ""}${entry.end}`;
}
