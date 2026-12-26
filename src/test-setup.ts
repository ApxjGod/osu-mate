/* test-setup.ts: runs before every file of tests. They compare English texts, whatever language the computer has. */
import { vi } from "vitest";

vi.stubGlobal("navigator", { language: "en" });
