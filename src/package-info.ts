import pkg from "../package.json" with { type: "json" };

export function packageLabel(): string {
	return `${pkg.name}@${pkg.version}`;
}
