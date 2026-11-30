// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appDirName,
  extractAppPackage,
  isAppPackageFile,
  isSafeEntry,
  packageDirName,
  readAppPackageMarker,
  restoreAppPackageLinks,
} from "./app-package.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "obapp-unit-")));
  dirs.push(dir);
  return dir;
};
const tar = (file: string, dir: string, entries = ["."]) =>
  execFileSync("tar", ["-czf", file, "-C", dir, ...entries], { env: { ...process.env, COPYFILE_DISABLE: "1" } });

function source(root: string, marker: Record<string, unknown> | null = { format: 1, id: "demo", version: "1.0.0", commit: "abcdef123456", links: [{ path: "node_modules/@d/core", target: "../../packages/core" }] }) {
  const dir = join(root, "src");
  mkdirSync(join(dir, "packages", "core"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
  writeFileSync(join(dir, "packages", "core", "index.js"), "export {};\n");
  if (marker) writeFileSync(join(dir, ".openbuddy-app.json"), JSON.stringify(marker));
  return dir;
}

describe("应用包 (.obapp)", () => {
  it("解压、读标记、重建链接", async () => {
    const root = tmp();
    const file = join(root, "demo.obapp");
    tar(file, source(root));
    const dest = join(root, "out");
    const marker = await extractAppPackage(file, dest);
    expect(marker).toMatchObject({ id: "demo", version: "1.0.0", commit: "abcdef123456" });
    expect(readAppPackageMarker(dest)?.id).toBe("demo");
    expect(await restoreAppPackageLinks(dest, marker.links)).toBe(1);
    const link = join(dest, "node_modules", "@d", "core");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(link, "index.js"), "utf8")).toContain("export");
  });

  it("缺 marker 拒绝", async () => {
    const root = tmp();
    const file = join(root, "demo.obapp");
    tar(file, source(root, null));
    await expect(extractAppPackage(file, join(root, "out"))).rejects.toThrow(/缺少 \.openbuddy-app\.json/);
  });

  it("格式版本过新拒绝", async () => {
    const root = tmp();
    const file = join(root, "demo.obapp");
    tar(file, source(root, { format: 99, id: "demo", links: [] }));
    await expect(extractAppPackage(file, join(root, "out"))).rejects.toThrow(/格式 99/);
  });

  it("归档里有符号链接拒绝", async () => {
    const root = tmp();
    const dir = source(root);
    symlinkSync("/etc", join(dir, "evil"));
    const file = join(root, "demo.obapp");
    tar(file, dir);
    await expect(extractAppPackage(file, join(root, "out"))).rejects.toThrow(/不允许链接/);
  });

  it("不是 gzip tar 拒绝", async () => {
    const root = tmp();
    const file = join(root, "demo.obapp");
    writeFileSync(file, "not a tar");
    await expect(extractAppPackage(file, join(root, "out"))).rejects.toThrow(/invalid_app_package/);
  });

  it("链接越界拒绝", async () => {
    const root = tmp();
    await expect(restoreAppPackageLinks(root, [{ path: "a", target: "../../etc" }])).rejects.toThrow(/越界/);
    await expect(restoreAppPackageLinks(root, [{ path: "../a", target: "b" }])).rejects.toThrow(/不安全/);
    await expect(restoreAppPackageLinks(root, [{ path: "a", target: "/etc" }])).rejects.toThrow(/不安全/);
    // 悬空目标跳过。
    expect(await restoreAppPackageLinks(root, [{ path: "a", target: "missing" }])).toBe(0);
  });

  it("路径与命名工具", () => {
    expect(isSafeEntry("./a/b")).toBe(true);
    expect(isSafeEntry("a/../../b")).toBe(false);
    expect(isSafeEntry("/etc/passwd")).toBe(false);
    expect(isSafeEntry("C:/x")).toBe(false);
    expect(isAppPackageFile("/x/upup-1.obapp")).toBe(true);
    expect(isAppPackageFile("/x/upup.zip")).toBe(false);
    expect(packageDirName({ version: "2026.10.11", commit: "1e465231abcd" }, "x")).toBe("2026.10.11-1e465231");
    expect(appDirName("@scope/name")).toBe("scope__name");
  });
});
