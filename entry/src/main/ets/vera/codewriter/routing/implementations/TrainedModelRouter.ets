import { CodeRequestPipelines } from '../CodeRequestRouter'
import { TrainedSectionInitialPipeline } from '../../pipelines/section/initial/Trained'
import { TrainedSectionEditPipeline } from '../../pipelines/section/edit/Trained'
import { TrainedSectionRewritePipeline } from '../../pipelines/section/rewrite/Trained'
import { TrainedFunctionBodiesPipeline } from '../../pipelines/function/bodies/Trained'
import { TrainedFunctionBodiesRepairPipeline } from '../../pipelines/function/repair/Trained'
import { TrainedSurfacePipeline } from '../../pipelines/program/surface/Trained'
import { TrainedProgramRewritePipeline } from '../../pipelines/program/rewrite/Trained'
import { TrainedWidgetInitialPipeline } from '../../pipelines/widget/initial/Trained'
import { TrainedWidgetRepairPipeline } from '../../pipelines/widget/repair/Trained'
import { TrainedProgramEditPipeline } from '../../pipelines/program/edit/Trained'
import { TrainedProgramRepairPipeline } from '../../pipelines/program/repair/Trained'
/** `formOnly`: the section, app and widget writers send the answer's form alone (LocalPrompt.localForm), for a model trained so. */
export function trainedModelPipelines(requestsV2: boolean, adapters: string[], unwrapSource: boolean = false,
    formOnly: boolean = false): CodeRequestPipelines {
  let pipelines = new CodeRequestPipelines()
  pipelines.sectionInitial = new TrainedSectionInitialPipeline(requestsV2, adapters, unwrapSource, formOnly)
  pipelines.sectionEdit = new TrainedSectionEditPipeline(requestsV2, adapters, unwrapSource, formOnly)
  pipelines.sectionRewrite = new TrainedSectionRewritePipeline(requestsV2, adapters, unwrapSource, formOnly)
  pipelines.functionBodies = new TrainedFunctionBodiesPipeline(requestsV2, adapters, unwrapSource)
  pipelines.functionBodiesRepair = new TrainedFunctionBodiesRepairPipeline(requestsV2, adapters, unwrapSource)
  pipelines.surface = new TrainedSurfacePipeline(requestsV2, adapters, unwrapSource)
  pipelines.programRewrite = new TrainedProgramRewritePipeline(requestsV2, adapters, unwrapSource)
  pipelines.widgetInitial = new TrainedWidgetInitialPipeline(requestsV2, adapters, unwrapSource, formOnly)
  pipelines.widgetRepair = new TrainedWidgetRepairPipeline(requestsV2, adapters, unwrapSource, formOnly)
  pipelines.programEdit = new TrainedProgramEditPipeline(requestsV2, adapters, unwrapSource)
  pipelines.programRepair = new TrainedProgramRepairPipeline(requestsV2, adapters, unwrapSource)
  return pipelines
}
