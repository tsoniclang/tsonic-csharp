import type {
  Node,
} from "@tsonic/tsts";
import type {
  TargetTypeRef,
} from "../../target-model/types/index.js";
import type {
  CsharpProjectTypeClassifications,
} from "../../analysis/project-types/index.js";
import type {
  CsharpObjectShapeClassifications,
} from "../../analysis/objects/index.js";
import type {
  CsharpArtifactGraph,
} from "./artifacts/index.js";
import type {
  CsharpSourceNameResolver,
} from "../../analysis/names/index.js";
import type {
  CsharpTargetProgram,
} from "../../analysis/program/model.js";
import type { SourceFile } from "@tsonic/tsts";
import type { CsharpExpression, CsharpMethodDeclaration } from "../target-ast/roslyn/index.js";

export interface CsharpPlanningTypeClassifications {
  resolveNode(
    node: Node | undefined,
    sourceFile?: SourceFile,
  ): TargetTypeRef | undefined;
  resolveStorage(
    node: Node | undefined,
    sourceFile?: SourceFile,
  ): TargetTypeRef | undefined;
  resolveReadStorage(
    node: Node | undefined,
    sourceFile?: SourceFile,
  ): TargetTypeRef | undefined;
}

export interface CsharpPlanningTypeView {
  readonly classifications: CsharpPlanningTypeClassifications;
  readonly objectShapes: CsharpObjectShapeClassifications;
  readonly projectTypes: CsharpProjectTypeClassifications;
}

export interface CsharpPlanningScope {
  readonly typeParameterNames?: ReadonlyMap<string, string>;
  readonly classValues?: ReadonlyMap<Node, CsharpExpression>;
  readonly capturedBindings?: ReadonlyMap<Node, CsharpExpression>;
  readonly captureFrames?: ReadonlyMap<Node, CsharpExpression>;
  readonly capturedReceivers?: ReadonlyMap<Node, CsharpExpression>;
  readonly nativeCallableBody?: Node;
  readonly presentOptionalValues?: ReadonlySet<Node>;
  readonly generatedMethods?: Map<Node, CsharpMethodDeclaration>;
  readonly sourceThisBinding?: {
    readonly name: string;
    readonly targetType: TargetTypeRef;
  };
}

export function createCsharpMemberPlanningContext(
  input: CsharpPlanningContext,
): CsharpPlanningContext {
  return Object.freeze({
    ...input,
    scope: Object.freeze({ ...input.scope, generatedMethods: new Map<Node, CsharpMethodDeclaration>() }),
  });
}

export interface CsharpPlanningContext {
  readonly storageExpression?: Node;
  readonly program: CsharpTargetProgram;
  readonly host: CsharpTargetProgram["host"];
  readonly types: CsharpPlanningTypeView;
  readonly artifacts: CsharpArtifactGraph;
  readonly outputIdentities: { resolveRequired(fileName: string): { readonly className: string } };
  readonly names: CsharpSourceNameResolver;
  readonly scope: CsharpPlanningScope;
}

export function createCsharpThisBindingPlanningContext(
  input: CsharpPlanningContext,
  name: string,
  targetType: TargetTypeRef,
): CsharpPlanningContext {
  return Object.freeze({
    ...input,
    scope: Object.freeze({
      ...input.scope,
      sourceThisBinding: Object.freeze({ name, targetType }),
    }),
  });
}
