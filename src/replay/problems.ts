/** 把問題清單排成項目符號，每個問題一行。 */
export function bulletList(problems: string[]): string {
	return problems.map((problem) => `- ${problem}`).join("\n");
}
