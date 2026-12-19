interface RetainedSource { path: string; bucket?: string; generation?: string; googleHealthExerciseType?: string }

export function retainedSourceReferences(event: Record<string, any>): RetainedSource[] {
  const files = Array.isArray(event.originalFiles) && event.originalFiles.length ? event.originalFiles
    : event.originalFile ? [event.originalFile] : [];

  return files.map((source: RetainedSource) => {
    const reference: RetainedSource = { path: source?.path };

    if (source?.bucket) reference.bucket = source.bucket;

    if (source?.generation) reference.generation = source.generation;

    if (source?.googleHealthExerciseType) reference.googleHealthExerciseType = source.googleHealthExerciseType;

    return reference;
  });
}

export function retainedSourceRevision(event: Record<string, any>): string {
  return JSON.stringify(retainedSourceReferences(event));
}
