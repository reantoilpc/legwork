import * as z from "zod";
import { Assumption } from "./assumption.js";
import {
	Amount,
	duplicateMessage,
	Id,
	type IssuePath,
	NonEmptyText,
	reportDuplicates,
	reportRepeatedValues,
	requireSourceWhenVerified,
	Source,
	Timestamp,
	WebLink,
} from "./common.js";

const IsoDate = z.iso.date();

// 24 小時制時:分，例如 09:30
const ClockTime = z.iso.time({ precision: -1 });

const TimeZone = z.string().refine(isKnownTimeZone, {
	message: "不是有效的 IANA 時區，例如 Asia/Tokyo",
});

function isKnownTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone });
		return true;
	} catch {
		return false;
	}
}

// 國碼、數字、空白、連字號與括號組成的電話，例如 +81-3-0000-0000、110
const Phone = z.string().regex(/^\+?[0-9][0-9 ()-]*$/);

const Coordinates = z.strictObject({
	lat: z.number().min(-90).max(90),
	lng: z.number().min(-180).max(180),
});

const Place = z.strictObject({
	name: NonEmptyText,
	nameLocal: NonEmptyText.optional(),
	address: NonEmptyText.optional(),
	/** 當地語言地址，給計程車司機看。 */
	addressLocal: NonEmptyText.optional(),
	coordinates: Coordinates.optional(),
});

/** 當地幣別與本國幣別並列；兩者都由同一天的匯率換算。 */
const Money = z
	.strictObject({
		local: Amount,
		home: Amount,
		rateDate: IsoDate,
	})
	.superRefine((money, ctx) => {
		// 第一版不支援國內旅行，兩種幣別相同只可能是填錯
		if (money.local.currency === money.home.currency) {
			ctx.addIssue({
				code: "custom",
				message: "當地幣別與本國幣別不能相同",
				path: ["home", "currency"],
			});
		}
	});

/** 整趟估計總花費的區間，含餐費；引擎拿上限與需求清單的預算比較。 */
const BudgetSummary = z
	.strictObject({
		low: Money,
		high: Money,
		/** 估算包含的花費類別，例如門票、交通、餐費。 */
		includes: z.array(NonEmptyText).min(1),
		basis: NonEmptyText,
		/** 估計上限超過預算時說明為什麼超支。 */
		overrunReason: NonEmptyText.optional(),
	})
	.superRefine((summary, ctx) => {
		const { low, high } = summary;
		if (low.local.currency !== high.local.currency) {
			ctx.addIssue({
				code: "custom",
				message: "下限與上限的當地幣別要相同",
				path: ["high", "local", "currency"],
			});
		}
		if (low.home.currency !== high.home.currency) {
			ctx.addIssue({
				code: "custom",
				message: "下限與上限的本國幣別要相同",
				path: ["high", "home", "currency"],
			});
			return;
		}
		if (low.home.amount > high.home.amount) {
			ctx.addIssue({
				code: "custom",
				message: "估計花費的下限不得大於上限",
				path: ["high", "home", "amount"],
			});
		}
	});

const BookingSource = z.strictObject({ bookingId: Id });

/** 擁有者在需求清單提供的資訊（例如旅遊保險理賠電話），id 對應需求編號。 */
const RequirementSource = z.strictObject({ requirementId: Id });

const Provenance = z
	.strictObject({
		status: z.enum(["verified", "inferred", "unconfirmed"]),
		/** 網路來源，或擁有者提供的訂位憑證（例如班機時間、住宿地址）與需求清單。 */
		sources: z.array(z.union([Source, BookingSource, RequirementSource])),
		note: NonEmptyText.optional(),
		/** 這段依賴的假設，對應 itinerary.assumptions 的 id。 */
		assumptionIds: z.array(Id).optional(),
	})
	.superRefine(requireSourceWhenVerified)
	.superRefine((info, ctx) => {
		if (info.status === "unconfirmed" && info.note === undefined) {
			ctx.addIssue({
				code: "custom",
				message: "待確認的資訊要說明待確認什麼",
				path: ["note"],
			});
		}
		if (info.assumptionIds?.length && info.status !== "unconfirmed") {
			ctx.addIssue({
				code: "custom",
				message: "依賴假設的資訊要標為待確認",
				path: ["status"],
			});
		}
	});

const PracticalInfo = z.strictObject({
	id: Id,
	category: z.enum([
		"lodging",
		"medical",
		"consulate",
		"insurance",
		"emergency",
		"other",
	]),
	title: NonEmptyText,
	place: Place.optional(),
	phone: Phone.optional(),
	url: WebLink.optional(),
	note: NonEmptyText.optional(),
	provenance: Provenance,
});

const RelativeFilePath = z
	.string()
	.min(1)
	.refine(
		(path) =>
			!path.startsWith("/") &&
			!path.includes("\\") &&
			!path.includes(":") &&
			!path.split("/").includes(".."),
		{ message: "要是該趟旅行資料夾內的相對路徑" },
	);

const QrCode = z.union([
	z.strictObject({ payload: NonEmptyText }),
	z.strictObject({ imagePath: RelativeFilePath }),
]);

const Booking = z.strictObject({
	id: Id,
	kind: z.enum(["flight", "lodging", "ticket", "other"]),
	title: NonEmptyText,
	/** 訂位代號；部分票券只有 QR code，所以可省略。 */
	reference: NonEmptyText.optional(),
	summary: NonEmptyText,
	date: IsoDate.optional(),
	qrCode: QrCode.optional(),
});

/**
 * 勾選狀態不放在這裡：行程資料每次重新統整都會整份重產，
 * 勾選狀態另存為 todoProgress，以 id 對應，日後全家同步也只需要同步那一份。
 */
const Todo = z.strictObject({
	id: Id,
	title: NonEmptyText,
	detail: NonEmptyText.optional(),
	/** 開賣時間；只知道日期時填日期，知道時刻時要帶時區。 */
	salesOpenAt: z.union([IsoDate, Timestamp]).optional(),
	dueDate: IsoDate.optional(),
	links: z.array(z.strictObject({ label: NonEmptyText, url: WebLink })),
	provenance: Provenance,
});

const Transport = z.strictObject({
	mode: z.enum([
		"walk",
		"train",
		"subway",
		"bus",
		"taxi",
		"car",
		"flight",
		"ferry",
		"other",
	]),
	summary: NonEmptyText,
	durationMinutes: z.int().positive(),
	cost: Money.optional(),
});

const RainPlan = z.strictObject({
	title: NonEmptyText,
	detail: NonEmptyText.optional(),
	place: Place.optional(),
	provenance: Provenance,
});

const TimelineEntry = z
	.strictObject({
		id: Id,
		start: ClockTime,
		end: ClockTime.optional(),
		/** 夜間交通等跨午夜的項目：結束時間屬於隔天。 */
		endsNextDay: z.literal(true).optional(),
		kind: z.enum([
			"sight",
			"meal",
			"shopping",
			"transit",
			"rest",
			"lodging",
			"other",
		]),
		title: NonEmptyText,
		titleLocal: NonEmptyText.optional(),
		place: Place.optional(),
		/** 從上一站到這一站的交通。 */
		getThere: Transport.optional(),
		cost: Money.optional(),
		rainPlan: RainPlan.optional(),
		note: NonEmptyText.optional(),
		provenance: Provenance,
	})
	.superRefine((entry, ctx) => {
		if (entry.endsNextDay && entry.end === undefined) {
			ctx.addIssue({
				code: "custom",
				message: "標記隔天結束時必須填結束時間",
				path: ["endsNextDay"],
			});
		}
		if (entry.end === undefined) return;
		if (!entry.endsNextDay && entry.end < entry.start) {
			ctx.addIssue({
				code: "custom",
				message: "結束時間早於開始時間；跨午夜的項目請標記隔天結束",
				path: ["end"],
			});
		}
		if (entry.endsNextDay && entry.end >= entry.start) {
			ctx.addIssue({
				code: "custom",
				message:
					"標記隔天結束時，結束時間必須早於開始時間（項目不可超過 24 小時）",
				path: ["end"],
			});
		}
	});

const Weather = z.strictObject({
	/** climate：離出發超過預報範圍時的歷年平均；forecast：每日預報。 */
	kind: z.enum(["climate", "forecast"]),
	summary: NonEmptyText.optional(),
	tempHighC: z.number(),
	tempLowC: z.number(),
	precipitationProbabilityPct: z.number().min(0).max(100).optional(),
	precipitationMm: z.number().nonnegative().optional(),
	source: Source,
});

const Day = z.strictObject({
	date: IsoDate,
	title: NonEmptyText.optional(),
	/** 天氣排程尚未取得資料時省略。 */
	weather: Weather.optional(),
	timeline: z.array(TimelineEntry),
});

const Trip = z.strictObject({
	title: NonEmptyText,
	destination: z.strictObject({
		name: NonEmptyText,
		nameLocal: NonEmptyText.optional(),
		// ISO 3166-1 alpha-2 國碼，例如 JP、TH
		countryCode: z.string().regex(/^[A-Z]{2}$/),
		timeZone: TimeZone,
		coordinates: Coordinates.optional(),
	}),
	startDate: IsoDate,
	endDate: IsoDate,
});

export const Itinerary = z
	.strictObject({
		formatVersion: z.literal(0),
		generatedAt: Timestamp,
		trip: Trip,
		practicalInfo: z.array(PracticalInfo),
		bookings: z.array(Booking),
		todos: z.array(Todo),
		days: z.array(Day).min(1),
		/** 舊行程沒有這個欄位；新統整的結果由引擎要求必填。 */
		budgetSummary: BudgetSummary.optional(),
		assumptions: z.array(Assumption).optional(),
	})
	.superRefine((itinerary, ctx) => {
		const { trip } = itinerary;
		if (trip.endDate < trip.startDate) {
			ctx.addIssue({
				code: "custom",
				message: "結束日早於開始日",
				path: ["trip", "endDate"],
			});
		}

		const datedDays = itinerary.days.map((day, index) => ({
			value: day.date,
			path: ["days", index, "date"],
		}));
		const isWithinTrip = (date: string) =>
			date >= trip.startDate && date <= trip.endDate;
		for (const { value, path } of datedDays) {
			if (!isWithinTrip(value)) {
				ctx.addIssue({
					code: "custom",
					message: "日期不在旅行起訖日之間",
					path,
				});
			}
		}
		// 超出起訖日的日期已經回報過，不再重複回報為日期重複
		reportRepeatedValues(
			datedDays.filter(({ value }) => isWithinTrip(value)),
			ctx,
			(date) => `${date} 出現不只一次`,
		);

		reportDuplicates(itinerary.practicalInfo, "id", ctx, ["practicalInfo"]);
		reportDuplicates(itinerary.bookings, "id", ctx, ["bookings"]);
		reportDuplicates(itinerary.todos, "id", ctx, ["todos"]);
		reportDuplicateTimelineIds(itinerary.days, ctx);
		reportDuplicates(itinerary.assumptions ?? [], "id", ctx, ["assumptions"]);
		reportUnknownReferences(itinerary, ctx);
	});

export type Itinerary = z.infer<typeof Itinerary>;
export type Provenance = z.infer<typeof Provenance>;

function reportDuplicateTimelineIds(
	days: Itinerary["days"],
	ctx: z.RefinementCtx,
): void {
	// 時間軸項目的 id 要整趟唯一，不只是單日內唯一，修改與重排才能精準指到某一項
	reportRepeatedValues(
		days.flatMap((day, dayIndex) =>
			day.timeline.map((entry, entryIndex) => ({
				value: entry.id,
				path: ["days", dayIndex, "timeline", entryIndex, "id"],
			})),
		),
		ctx,
		duplicateMessage("id"),
	);
}

function reportUnknownReferences(
	itinerary: Itinerary,
	ctx: z.RefinementCtx,
): void {
	const bookingIds = new Set(itinerary.bookings.map((booking) => booking.id));
	const assumptionIds = new Set(
		(itinerary.assumptions ?? []).map((assumption) => assumption.id),
	);
	forEachProvenance(itinerary, (provenance, path) => {
		provenance.sources.forEach((source, index) => {
			if ("bookingId" in source && !bookingIds.has(source.bookingId)) {
				ctx.addIssue({
					code: "custom",
					message: `找不到訂位憑證「${source.bookingId}」`,
					path: [...path, "provenance", "sources", index, "bookingId"],
				});
			}
		});
		provenance.assumptionIds?.forEach((id, index) => {
			if (!assumptionIds.has(id)) {
				ctx.addIssue({
					code: "custom",
					message: `找不到假設「${id}」`,
					path: [...path, "provenance", "assumptionIds", index],
				});
			}
		});
	});
}

/** 走訪行程中每一個帶 provenance 的地方：實用資訊、待辦、時間表與雨天備案。 */
export function forEachProvenance(
	itinerary: Itinerary,
	check: (provenance: Provenance, path: IssuePath) => void,
): void {
	itinerary.practicalInfo.forEach((info, i) => {
		check(info.provenance, ["practicalInfo", i]);
	});
	itinerary.todos.forEach((todo, i) => {
		check(todo.provenance, ["todos", i]);
	});
	itinerary.days.forEach((day, d) => {
		day.timeline.forEach((entry, e) => {
			check(entry.provenance, ["days", d, "timeline", e]);
			if (entry.rainPlan) {
				check(entry.rainPlan.provenance, [
					"days",
					d,
					"timeline",
					e,
					"rainPlan",
				]);
			}
		});
	});
}
