import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { maskNonCode } from "./source-code-mask.mjs";
import {
  collectSelectedEvidenceFindings,
  collectSelectedEvidenceFindingsForSource,
  selectedEvidenceForbiddenRules,
} from "./selected-evidence-audit.mjs";

const repoRoot = new URL("../..", import.meta.url).pathname;

test("selected-evidence scanner distinguishes compiler fields from non-code text", () => {
  const findings = collectSelectedEvidenceFindingsForSource("src/example.ts", [
    "",
    "const raw = node.Text;",
    'const namespaceName = "System.Text.Json";',
    "const template = `System.Text.Json ${node.Text}`;",
    "// ignored.Text",
    "/* ignored.Text */",
  ].join("\n"));
  assert.deepEqual(findings.map(({ ruleId, line }) => ({ ruleId, line })), [
    { ruleId: "raw-Text", line: 2 },
    { ruleId: "raw-Text", line: 4 },
  ]);
});

test("C# contains no low-level source semantic queries", () => {
  assert.deepEqual(collectSelectedEvidenceFindings(repoRoot).filter(finding => finding.ruleId.startsWith("source-query.")), []);
});

test("semantic product code contains no forbidden reconstruction mechanism", () => {
  const forbiddenRuleIds = new Set(
    selectedEvidenceForbiddenRules.map((rule) => rule.id),
  );
  const findings = collectSelectedEvidenceFindings(repoRoot).filter((finding) => forbiddenRuleIds.has(finding.ruleId));
  const metadata = findings.filter(finding => finding.file === "src/target-model/metadata/immutable.ts" && finding.ruleId === "raw-ownKeys");
  assert.equal(metadata.length, 1);
  assert.match(metadata[0].snippet, /Reflect\.ownKeys\(descriptors\)/u);
  const violations = findings
    .filter(finding => !metadata.includes(finding))
    .map((finding) =>
      `${finding.file}:${finding.line}: ${finding.ruleId}: ${finding.snippet}`);
  assert.deepEqual(violations, []);
});

test("metadata validation stays independent of compiler subjects and semantic reconstruction", () => {
  const metadata = readFileSync(join(repoRoot, "src/target-model/metadata/immutable.ts"), "utf8");
  assert.doesNotMatch(maskNonCode(metadata), /\bimport\b|\b(?:node|subject|symbol|signature|checker|semantics|sourceType)\b/u);
  const probe = 'const result = Reflect.ownKeys(node);';
  for (const file of ["src/analysis/project/model.ts", "src/backend/planner/host-program/scalar-program.ts",
    "src/target-model/types/snapshot.ts", "src/policy/example.ts"]) {
    assert.deepEqual(collectSelectedEvidenceFindingsForSource(file, probe).map(finding => finding.ruleId), ["raw-ownKeys"]);
  }
});

test("semantic product paths do not catch checker failures and continue", () => {
  const forbidden = sourceFiles(join(repoRoot, "src")).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    return catchBlocks(source).flatMap(({ block, line }) => {
      const catchesSemanticFailure = /\b(?:semantics|queries)\.[A-Za-z_$][A-Za-z0-9_$]*\s*\(/u.test(block);
      const continuesWithMissingEvidence = /\breturn\s+(?:undefined|false|null)\b/u.test(block);
      return catchesSemanticFailure && continuesWithMissingEvidence
        ? [`${relative(repoRoot, file).split(sep).join("/")}:${line}`]
        : [];
    });
  });
  assert.deepEqual(forbidden, []);
});

test("C# consumes shared source semantics instead of raw compiler query containers", () => {
  const rules = [
    ["raw checker container", /\.checker\b/gu],
    ["raw type-shape container", /\.typeShape\b/gu],
    ["raw source-file query type", /\bSourceFileQueries\b/gu],
    ["raw type-checker query type", /\bTypeCheckerQueries\b/gu],
    ["raw type-shape query type", /\bTypeShapeQueries\b/gu],
    ["raw source-file query factory", /\bgetSourceFileQueries\b/gu],
    ["raw checked program", /\bCheckedSourceProgram\b/gu],
  ];
  const violations = sourceFiles(join(repoRoot, "src")).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    const relativeFile = relative(repoRoot, file).split(sep).join("/");
    return rules.flatMap(([name, pattern]) => {
      pattern.lastIndex = 0;
      return [...source.matchAll(pattern)].map((match) =>
        `${relativeFile}:${source.slice(0, match.index).split("\n").length}: ${name}`);
    });
  });
  assert.deepEqual(violations, []);
});

test("operation rendering consumes the handoff's selected signatures, members and places", () => {
  const handoff = readFileSync(join(repoRoot, "src/compilation/session.ts"), "utf8");
  assert.match(handoff, /\bhandoff:\s*TargetHandoff\s*=\s*\(program, configured\)/u);
  assert.match(handoff, /\bplanScalarProgram\(program,/u);
  const calls = readFileSync(join(repoRoot, "src/backend/planner/host-program/native-call.ts"), "utf8");
  assert.match(calls, /index\.types\.signatures\[decision\.completion\.signature\]/u);
  assert.match(calls, /reflection\.qualifiedMemberSignatures\(module\.moduleSpecifier, module\.providerModuleId, exportId, memberId, signatureId\)/u);
  const body = readFileSync(join(repoRoot, "src/backend/planner/host-program/scalar-body.ts"), "utf8");
  assert.match(body, /\bfunction placeOf\(body: MirBody\b/u);
});

test("C# does not reopen or parse TypeScript RegExp literals", () => {
  assert.deepEqual(productHits(/\.regularExpressionLiteral\s*\(|\b(?:parseRegularExpressionLiteral|validateCsharpJsRegExpPatternAndFlags)\b/gu), []);
});

test("retired target observation and operation-fact architecture is absent", () => {
  const forbidden = /\b(?:registerTargetSemanticProvider|TargetSemanticProvider|TargetOperationFact|SelectedTargetSignatureFact|deferObservation|csharpRuntimeCarrierFactKey|recordCsharpRuntimeCarrierFact|csharpTargetOperationFact|surfaceTargetOperationFact)\b/gu;
  const hits = productHits(forbidden);
  assert.deepEqual(hits, []);
});

test("generic method type arguments come only from shared selected call evidence", () => {
  const forbidden = /\b(?:TypeArguments|getSourceCallTypeParameterSubstitutions|addInferredTargetTypeParameterSubstitutions|inferMethodTypeArguments|inferTypeArgumentsFromCallback)\b/gu;
  assert.deepEqual(productHits(forbidden), []);
  assert.deepEqual(productHits(/\bsourceSelectedMethodTypeArguments\b/gu), []);
  const calls = readFileSync(join(repoRoot, "src/backend/planner/host-program/native-call.ts"), "utf8");
  assert.match(calls, /index\.types\.signatures\[decision\.api\.signature\]\?\.typeParameters/u);
  assert.match(calls, /decision\.bindings\.methodBindings/u);
  assert.match(calls, /actual\.get\(binder\.declaration\)/u);
});

test("provider relations never recover identity through optional fallback", () => {
  const forbidden = /\b(?:providerSourceSignatureId|providerMemberId\s*\?\?|providerDisambiguatedMemberId|getTargetMemberCandidatesForSelectedMember|getTargetArgumentSubjectsForMember)\b/gu;
  assert.deepEqual(productHits(forbidden), []);
});

test("selected-evidence fixtures do not fabricate non-contract request fields", () => {
  const scannerFile = new URL(import.meta.url).pathname;
  const hits = sourceFiles(join(repoRoot, "test"))
    .filter((file) => file !== scannerFile)
    .filter((file) =>
      readFileSync(file, "utf8").includes("sourceSelectedContainerSymbol"))
    .map((file) => relative(repoRoot, file).split(sep).join("/"));
  assert.deepEqual(hits, []);
});

function productHits(pattern) {
  return sourceFiles(join(repoRoot, "src")).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    pattern.lastIndex = 0;
    return [...source.matchAll(pattern)].map((match) =>
      `${relative(repoRoot, file).split(sep).join("/")}:${source.slice(0, match.index).split("\n").length}`);
  });
}

function sourceFiles(directory) {
  return readdirSync(directory).flatMap((entryName) => {
    const path = join(directory, entryName);
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : path.endsWith(".mjs") || path.endsWith(".ts")
        ? [path]
        : [];
  });
}

function catchBlocks(text) {
  const blocks = [];
  const pattern = /\bcatch\s*(?:\([^)]*\))?\s*\{/gu;
  for (const match of text.matchAll(pattern)) {
    const open = (match.index ?? 0) + match[0].lastIndexOf("{");
    let depth = 1;
    let index = open + 1;
    while (index < text.length && depth > 0) {
      if (text[index] === "{") depth += 1;
      if (text[index] === "}") depth -= 1;
      index += 1;
    }
    blocks.push({
      block: text.slice(open + 1, Math.max(open + 1, index - 1)),
      line: text.slice(0, open).split("\n").length,
    });
  }
  return blocks;
}
