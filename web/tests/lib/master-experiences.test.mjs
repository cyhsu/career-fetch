import test from "node:test";
import assert from "node:assert/strict";
import { experiencePreview, reportEvidence } from "../../../lib/master-experiences.mjs";
import { experienceSaveBody, mergeExperiences } from "../../src/lib/experience-merge.mjs";
import { decideCvWrite } from "../../src/lib/cv-write.mjs";

test("nested roles retain employer identity through approval and reload", () => {
  const files = [{ name: "history.md", content: "## Experience\n### North\n#### Lead\n- SQL\n### South\n#### Lead\n- SQL" }];
  const roles = experiencePreview("", files).proposals[0].entries.filter(e => e.facts.length);
  const saved = mergeExperiences("", roles);
  const reload = experiencePreview(saved, files);
  assert.deepEqual(reload.current.map(e => e.label), ["North — Lead", "South — Lead"]);
  assert.ok(reload.proposals[0].entries.filter(e => e.facts.length).every(e => e.duplicate));
});

test("multi-resume review preserves distinct roles and only appends approved blocks once", () => {
  const resume = "# CV\n## 工作經歷\n### Example\n- Python\n- SQL";
  const files = [
    { name: "old.md", content: "## Work Experience\n### Example\n- SQL\n- Python\n### Example\n- Kubernetes" },
    { name: "extra.md", content: "## 工作經驗\n### Example\n- Kubernetes\n## 專案\n### Other\n- Rust" },
  ];
  const entries = experiencePreview(resume, files).proposals.flatMap(p => p.entries);
  assert.deepEqual(entries.map(e => e.duplicate), [true, false, true, false]);
  assert.equal(entries[1].line, 5);
  const saved = mergeExperiences(resume, entries.slice(0, 3));
  assert.equal(saved.replace(/^<!--.*-->\n/m, ""), `${resume}\n\n## Work Experience\n\n### Example\n- Kubernetes\n`);
  const again = experiencePreview(saved, files).proposals[0].entries;
  assert.equal(mergeExperiences(saved, again), saved);
});

test("case-sensitive claims survive comparison within and between resumes", () => {
  const resume = "## Experience\n### North\n- Transferred 5 Mb/s";
  const files = [{ name: "rates.md", content: `${resume}\n### North\n- Transferred 5 MB/s\n### Both\n- 5 Mb/s\n- 5 MB/s` }];
  const entries = experiencePreview(resume, files).proposals[0].entries;
  assert.deepEqual(entries.map(e => e.duplicate), [true, false, false]);
  assert.deepEqual(entries[2].facts, ["- 5 Mb/s", "- 5 MB/s"]);
  const saved = mergeExperiences(resume, entries);
  const again = experiencePreview(saved, files);
  assert.deepEqual(again.current.map(e => e.facts), [
    ["- Transferred 5 Mb/s"], ["- Transferred 5 MB/s"], ["- 5 Mb/s", "- 5 MB/s"],
  ]);
  assert.equal(mergeExperiences(saved, again.proposals[0].entries), saved);
});

test("Web confirmation persists only selected source locations across preview reloads", () => {
  const base = { content: "# CV", exists: true };
  const files = [
    { name: "old --> 履歷.md", content: "## Work Experience\r\n### North\r\n- SQL\r\n\r\n- Python\r\n### Skip\r\n- Unapproved" },
    { name: "more.md", content: "## Projects\n### Demo\n\n- Rust" },
    { name: "private.md", content: "## Projects\n### Not selected" },
  ];
  const { proposals } = experiencePreview(base.content, files);
  assert.equal(experienceSaveBody(base, []), null);
  const selected = [proposals[0].entries[0], proposals[1].entries[0]];
  const body = JSON.parse(JSON.stringify(experienceSaveBody(base, selected)));
  assert.deepEqual(decideCvWrite(base, body), { ok: true, backup: true });
  assert.doesNotMatch(body.content, /Skip|Unapproved|private\.md|Not selected|old -->/);
  const disk = { content: body.content, exists: true };
  const { current } = experiencePreview(disk.content, []);
  assert.deepEqual(current.map(e => [e.source, e.line, e.factLines, e.facts]), [
    [files[0].name, 2, [3, 5], ["- SQL", "- Python"]],
    [files[1].name, 2, [4], ["- Rust"]],
  ]);
  const again = experiencePreview(disk.content, files).proposals;
  assert.equal(experienceSaveBody(disk, [again[0].entries[0], again[1].entries[0]]), null);
  assert.equal(again[0].entries[1].duplicate, false);
  const edited = experiencePreview(disk.content.replace("- SQL", "- SQLite"), []);
  assert.equal(edited.current[0].source, "resume.md");
  assert.equal(edited.current[1].source, "more.md");
});

test("report evidence uses archived JD only and cites the actual resume line", () => {
  const resume = "## Work Experience\n### Example\n- Managed Kubernetes\n## Skills\n- Python";
  assert.equal(reportEvidence(resume, "Kubernetes"), null);
  const evidence = reportEvidence(resume, "Rust\n## Job Description (archived verbatim)\nK8s and Python");
  assert.deepEqual(evidence.matches, [{ skill: "Kubernetes", label: "Example", line: 3, quote: "- Managed Kubernetes" }]);
  assert.deepEqual(evidence.missing, ["Python"]);
});
