import { Injectable, signal } from '@angular/core';
import type { ProviderServiceSectionId } from '../../shared/provider-data-flow-matrix/provider-data-flow-matrix.helper';
import type { DirectoryStatus } from './connections-directory.component';

@Injectable()
export class ConnectionsDirectoryState {
  readonly statuses = signal<Partial<Record<ProviderServiceSectionId, DirectoryStatus>>>({});
}
