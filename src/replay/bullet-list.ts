export function bulletList(lines: string[]): string {
	return lines.map((line) => `- ${line}`).join("\n");
}
