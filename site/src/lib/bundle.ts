import { statSync } from "node:fs";
import { join } from "node:path";

// Read the size of public/eprostor.mcpb at build time.
// The script "bun run bundle" changes this file, so the size is not fixed in code.
export function bundleSizeLabel(): string | null {
	try {
		const bytes = statSync(join(process.cwd(), "public", "eprostor.mcpb")).size;
		const kb = Math.round(bytes / 1024);
		return `${kb.toLocaleString("sl-SI")} kB`;
	} catch {
		return null;
	}
}
