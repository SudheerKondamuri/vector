import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { above, findFiles, firstFile, treeOf } from "../../lib/app-data/tree";

const files = ["package.json", "src/main/app/index.ts", "src/main/app/money.ts", "test/money.test.ts", "README.md"].map(path => ({ path, sizeBytes: 10 }));
describe("the files of a project", () => {
  it("shows folders with everything inside, and a chain of folders as one line", () => {
    const root = treeOf(files);
    assert.equal(root.count, 5);
    assert.deepEqual(root.files.map(file => file.path), ["package.json", "README.md"]);
    assert.deepEqual(root.folders.map(({ name, path, count }) => ({ name, path, count })), [{ name: "src/main/app", path: "src/main/app", count: 2 }, { name: "test", path: "test", count: 1 }]);
    assert.deepEqual(root.folders[0].files.map(file => file.path), ["src/main/app/index.ts", "src/main/app/money.ts"]);
  });
  it("does not join the top with its only folder", () => { const root = treeOf([{ path: "src/a.ts", sizeBytes: 1 }]); assert.equal(root.name, ""); assert.equal(root.folders[0].name, "src"); });
  it("keeps names that objects know already apart from folders", () => assert.equal(treeOf([{ path: "constructor/__proto__/a", sizeBytes: 1 }]).folders[0].name, "constructor/__proto__"));
  it("finds files, and opens the one that explains the project", () => {
    assert.deepEqual(findFiles(files, " MONEY ").map(file => file.path), ["src/main/app/money.ts", "test/money.test.ts"]);
    assert.equal(findFiles(files, "").length, 5);
    assert.equal(firstFile(files), "README.md");
    assert.equal(firstFile([{ path: "src/b.ts" }, { path: "a.txt" }]), "a.txt");
    assert.equal(firstFile([]), null);
    assert.deepEqual(above("src/main/a.ts"), ["src", "src/main"]);
  });
});
