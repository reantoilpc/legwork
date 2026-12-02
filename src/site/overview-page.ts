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
<p>${trip.destination.name}・${trip.startDate} ～ ${trip.endDate}</p>
</header>
<main>
${itinerary.days.map(renderDay)}
</main>`,
	});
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
${entry.place && html`<p class="place">地點：${entry.place.name}</p>`}
${entry.note && html`<p>${entry.note}</p>`}
</li>
`;
}

function timeRange(entry: TimelineEntry): string {
	if (entry.end === undefined) return entry.start;
	return `${entry.start}–${entry.endsNextDay ? "隔天 " : ""}${entry.end}`;
}
