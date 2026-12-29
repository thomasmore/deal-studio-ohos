import { CodeRequestPipelines, CodeRequestRouter } from '../CodeRequestRouter'
import { InferenceServer } from '../../../harness/model/Inference'
import { OperationCancellation } from '../../../OperationCancellation'
import { PromptSectionInitialPipeline } from '../../pipelines/section/initial/Default'
import { PromptSectionEditPipeline } from '../../pipelines/section/edit/Default'
import { PromptSectionRewritePipeline } from '../../pipelines/section/rewrite/Default'
import { PromptFunctionBodiesPipeline } from '../../pipelines/function/bodies/Default'
import { PromptFunctionBodiesRepairPipeline } from '../../pipelines/function/repair/Default'
import { PromptProgramRepairPipeline } from '../../pipelines/program/repair/Default'
import { PromptSurfacePipeline } from '../../pipelines/program/surface/Default'
import { PromptProgramEditPipeline } from '../../pipelines/program/edit/Default'
import { PromptProgramRewritePipeline } from '../../pipelines/program/rewrite/Default'
import { PromptWidgetInitialPipeline } from '../../pipelines/widget/initial/Default'
import { PromptWidgetRepairPipeline } from '../../pipelines/widget/repair/Default'

/** Existing prompt implementations. This is wiring, not a second routing strategy. */
export function promptCodeRequestPipelines(unwrapSource: boolean = false): CodeRequestPipelines {
  let pipelines = new CodeRequestPipelines()
  pipelines.sectionInitial = new PromptSectionInitialPipeline(unwrapSource)
  pipelines.sectionEdit = new PromptSectionEditPipeline(unwrapSource)
  pipelines.sectionRewrite = new PromptSectionRewritePipeline(unwrapSource)
  pipelines.functionBodies = new PromptFunctionBodiesPipeline(unwrapSource)
  pipelines.functionBodiesRepair = new PromptFunctionBodiesRepairPipeline(unwrapSource)
  pipelines.programRepair = new PromptProgramRepairPipeline(unwrapSource)
  pipelines.surface = new PromptSurfacePipeline(unwrapSource)
  pipelines.programEdit = new PromptProgramEditPipeline(unwrapSource)
  pipelines.programRewrite = new PromptProgramRewritePipeline(unwrapSource)
  pipelines.widgetInitial = new PromptWidgetInitialPipeline(unwrapSource)
  pipelines.widgetRepair = new PromptWidgetRepairPipeline(unwrapSource)
  return pipelines
}

/** Default composition with the exact injected inference instance; no implicit backend selection. */
export function createDefaultRouter(server: InferenceServer,
    cancellation?: OperationCancellation, pipelines: CodeRequestPipelines = promptCodeRequestPipelines()): CodeRequestRouter {
  return new CodeRequestRouter(server, pipelines, cancellation)
}
