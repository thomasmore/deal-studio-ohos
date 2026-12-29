import { CodeRequest, CodeResponse, ProgramRewriteRequest, ProgramRewriteResponse, SurfaceRequest,
  SurfaceResponse, ProgramRepairRequest, ProgramRepairResponse, ProgramEditRequest,
  ProgramEditResponse, FunctionBodiesRequest, FunctionBodiesResponse,
  FunctionBodiesRepairRequest, FunctionBodiesRepairResponse, WidgetRepairRequest,
  WidgetRepairResponse, WidgetInitialRequest, WidgetInitialResponse, SectionRewriteRequest,
  SectionRewriteResponse, SectionEditRequest, SectionEditResponse, SectionInitialRequest,
  SectionInitialResponse } from './routing/CodeRequestRouter'

/** Historical null-on-execution-error and unavailable-writer policy: preserve the operation result shape. */
function responseForRequest(request: CodeRequest): CodeResponse {
  if (request instanceof ProgramRewriteRequest) { return new ProgramRewriteResponse() }
  if (request instanceof SurfaceRequest) { return new SurfaceResponse() }
  if (request instanceof ProgramRepairRequest) { return new ProgramRepairResponse() }
  if (request instanceof ProgramEditRequest) { return new ProgramEditResponse() }
  if (request instanceof FunctionBodiesRequest) { return new FunctionBodiesResponse() }
  if (request instanceof FunctionBodiesRepairRequest) { return new FunctionBodiesRepairResponse() }
  if (request instanceof WidgetRepairRequest) { return new WidgetRepairResponse() }
  if (request instanceof WidgetInitialRequest) { return new WidgetInitialResponse() }
  if (request instanceof SectionRewriteRequest) { return new SectionRewriteResponse() }
  if (request instanceof SectionEditRequest) { return new SectionEditResponse() }
  if (request instanceof SectionInitialRequest) { return new SectionInitialResponse() }
  throw new Error('Unsupported code request class')
}


export function emptyCodeResponse<R extends CodeResponse>(request: CodeRequest<R>): R {
  // The concrete class branch above is the only type-erasure point.
  return responseForRequest(request) as R
}
