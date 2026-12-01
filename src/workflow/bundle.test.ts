import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { toWorkflowSchema } from "../contracts/index.js";
import type { IntegrationResult } from "../contracts/integration.js";
import type { PackDefinition } from "../contracts/pack.js";
import type { RequirementList } from "../contracts/requirements.js";
import type { ResearchResult } from "../contracts/research.js";
import type { ReviewVerdict } from "../contracts/verdict.js";
import type { AgentOptions } from "../engine/research-review.js";

const workflowPath = new URL(
	"../../.claude/workflows/legwork-plan.js",
	import.meta.url,
);

function workflowSource(): string {
	return readFileSync(workflowPath, "utf8");
}

const requirements: RequirementList = {
	requirements: [
		{ id: "kid-nap", text: "小孩每天 13:00 午睡", appliesTo: ["*"] },
		{ id: "kid-menu", text: "餐廳要有兒童餐", appliesTo: ["restaurants"] },
	],
	budget: { amount: 300000, currency: "JPY", covers: "整趟" },
};

const pack: PackDefinition = {
	id: "travel",
	title: "旅行",
	intakeQuestions: [],
	items: [
		{
			id: "sights",
			title: "景點",
			researchBrief: "找景點",
			rubric: "動線合理",
		},
		{
			id: "restaurants",
			title: "餐廳",
			researchBrief: "找餐廳",
			rubric: "可帶小孩",
		},
	],
	integratorRubric: "不衝突",
	outputFormat: "itinerary",
};

const applicable: Record<string, string[]> = {
	sights: ["kid-nap"],
	restaurants: ["kid-nap", "kid-menu"],
};

const integration: IntegrationResult = {
	itinerary: {
		formatVersion: 0,
		generatedAt: "2027-03-20T09:30:00+08:00",
		trip: {
			title: "東京親子遊",
			destination: { name: "東京", countryCode: "JP", timeZone: "Asia/Tokyo" },
			startDate: "2027-03-28",
			endDate: "2027-03-28",
		},
		practicalInfo: [],
		bookings: [],
		todos: [],
		days: [{ date: "2027-03-28", timeline: [] }],
	},
	coveredRequirementIds: ["kid-nap", "kid-menu"],
	gaps: [],
};

const validArgs = {
	requirements,
	pack,
	now: "2027-03-20T09:00:00+08:00",
};

function research(itemId: string): ResearchResult {
	return { summary: `${itemId} 的研究`, entries: [] };
}

function verdict(itemId: string, pass: boolean): ReviewVerdict {
	return {
		pass,
		checks: (applicable[itemId] ?? []).map((requirementId) => ({
			requirementId,
			met: pass,
			evidence: pass ? "已確認" : "沒有提到",
		})),
		fixes: pass ? [] : ["補上兒童餐的來源"],
		questionsForOwner: pass ? [] : ["可以接受沒有兒童餐嗎"],
	};
}

const schemaRoles = [
	[JSON.stringify(toWorkflowSchema("research")), "research"],
	[JSON.stringify(toWorkflowSchema("verdict")), "review"],
	[JSON.stringify(toWorkflowSchema("integration")), "integrate"],
] as const;

/** failing 裡的項目審核一律不通過；其餘照常通過。 */
function fakeAgent(failing: string[] = []) {
	const calls: string[] = [];
	const agent = async (_prompt: string, options: AgentOptions) => {
		calls.push(options.label);
		const schema = JSON.stringify(options.schema);
		const role = schemaRoles.find(([known]) => known === schema)?.[1];
		if (role === "integrate") return integration;
		const itemId = pack.items.find((item) =>
			options.label.includes(item.id),
		)?.id;
		if (!role || !itemId) return null;
		if (role === "research") return research(itemId);
		return verdict(itemId, !failing.includes(itemId));
	};
	return { agent, calls };
}

/**
 * 模擬 Workflow 執行環境：沒有 Node API，讀時鐘與亂數會丟例外。
 * 用獨立的 vm context 執行，限制才不會波及測試框架本身。
 */
async function runWorkflow(
	agent: (prompt: string, options: AgentOptions) => Promise<unknown>,
	args: unknown,
): Promise<unknown> {
	const context = createContext({});
	runInContext(
		`
		Date.now = () => { throw new Error("Date.now 在 Workflow 中不可用"); };
		Math.random = () => { throw new Error("Math.random 在 Workflow 中不可用"); };
		const RealDate = Date;
		globalThis.Date = new Proxy(RealDate, {
			construct(target, params) {
				if (params.length === 0) throw new Error("new Date() 在 Workflow 中不可用");
				return Reflect.construct(target, params);
			},
			apply() {
				throw new Error("Date() 在 Workflow 中不可用");
			},
		});
		`,
		context,
	);
	const AsyncFunction = runInContext(
		"(async function () {}).constructor",
		context,
	) as new (
		...params: string[]
	) => (...values: unknown[]) => Promise<unknown>;
	const body = workflowSource().replace(/^export /, "");
	const script = new AsyncFunction(
		"agent",
		"parallel",
		"pipeline",
		"phase",
		"log",
		"args",
		body,
	);
	const parallel = (thunks: (() => Promise<unknown>)[]) =>
		Promise.all(thunks.map((thunk) => thunk().catch(() => null)));
	const unavailable = () => {
		throw new Error("引擎不應使用 pipeline");
	};
	return script(
		agent,
		parallel,
		unavailable,
		() => {},
		() => {},
		args,
	);
}

describe("以 Workflow 執行打包產物", () => {
	it("全部項目通過且統整涵蓋所有需求時回傳行程", async () => {
		const { agent } = fakeAgent();

		const result = await runWorkflow(agent, validArgs);

		expect(result).toMatchObject({
			status: "ready",
			itinerary: integration.itinerary,
		});
	});
});
