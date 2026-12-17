import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import { test } from "node:test"
import { build } from "esbuild"
import ts from "typescript"

// Build each public API on its own. Type-only references are deliberately allowed.
// A runtime import of a site, React or Chrome storage must never leak into the core.
const dependencies = {
  preferences: [],
  images: [],
  buffer: [],
  remux: [],
  media: [],
  files: [],
  library: [],
  resume: [],
  xmedia: [],
  pinterest: [],
  bilibili: [],
  transfer: ["xmedia", "bilibili", "pinterest"],
  sites: ["xmedia", "bilibili", "pinterest"],
  i18n: [],
  exporter: ["media", "files", "buffer", "remux"],
  post: ["images", "preferences", "exporter", "media", "files", "buffer", "remux"],
  ui: ["resume", "post", "images", "preferences", "exporter", "media", "files", "i18n", "sites", "buffer", "remux"],
}

test("each module has an export-only TypeScript entry point", async () => {
  const folders = await readdir("extension", { withFileTypes: true })
  const entries = await Promise.all(folders.filter(folder => folder.isDirectory()).map(async ({ name }) => {
    const names = await readdir("extension/" + name)
    assert.ok(!names.includes("index.tsx"), name + " has a second entry point")
    return names.includes("index.ts") ? name : undefined
  }))
  assert.deepEqual(entries.filter(Boolean).sort(), Object.keys(dependencies).sort())
  for (const name of Object.keys(dependencies)) {
    const path = "extension/" + name + "/index.ts"
    const source = ts.createSourceFile(path, await readFile(path, "utf8"), ts.ScriptTarget.Latest, true)
    assert.ok(source.statements.length, path + " provides no exports")
    for (const statement of source.statements) {
      assert.ok(ts.isExportDeclaration(statement) && statement.moduleSpecifier,
        path + " contains an implementation: " + statement.getText(source))
      assert.ok(ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith("./"),
        path + " must re-export its own implementation files")
    }
  }
})

for (const [name, allowed] of Object.entries(dependencies)) {
  test(name + " bundles independently through its public entry point", async () => {
    const { metafile } = await build({
      entryPoints: ["extension/" + name + "/index.ts"],
      bundle: true, write: false, metafile: true, packages: "external",
      loader: { ".svg": "dataurl" },
    })
    for (const [file, info] of Object.entries(metafile.inputs)) {
      const module = file.split("/")[1]
      assert.ok(module === name || allowed.includes(module), name + " pulls in " + file)
      assert.doesNotMatch(file, /\/(chrome|youtube-main|x-main|bilibili-main|main)\.ts$/)
      for (const dependency of info.imports) {
        if (name !== "ui") assert.doesNotMatch(dependency.path, /^(react|react-dom|lucide-react)\b/)
        if (dependency.external || dependency.path.split("/")[1] === module) continue
        assert.match(dependency.path, /\/index\.tsx?$/, file + " accesses a private module file")
      }
    }
  })
}
