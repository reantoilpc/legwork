export function bulletList(problems: string[]): string {
	return problems.map((problem) => `- ${problem}`).join("\n");
}
