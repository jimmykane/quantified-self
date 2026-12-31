import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import type {
  ProviderDataFlowMatrixRoute,
  ProviderDataFlowMatrixRow,
} from './provider-data-flow-matrix.helper';

function routeStateLabel(route: ProviderDataFlowMatrixRoute): string {
  if (route.state === 'active') return 'On';

  if (route.state === 'checking') return 'Checking…';

  if (route.state === 'attention') return `Needs ${route.missingPermission || 'connection'}`;

  return 'Available';
}

@Component({
  selector: 'app-provider-data-flow-matrix',
  templateUrl: './provider-data-flow-matrix.component.html',
  styleUrl: './provider-data-flow-matrix.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [MatButtonModule, MatIconModule, NgTemplateOutlet],
})
export class ProviderDataFlowMatrixComponent {
  readonly rows = input<readonly ProviderDataFlowMatrixRow[]>([]);
  readonly caption = input('Automatic delivery routes through Quantified Self');
  readonly interactive = input(true);
  readonly compact = input(false);
  readonly showRouteState = input(true);
  readonly routeSelect = output<ProviderDataFlowMatrixRoute>();

  readonly presentationRows = computed(() => {
    const showState = this.showRouteState();
    const manage = this.interactive();

    return this.rows().map(row => ({
      ...row,
      cells: row.cells.map(cell => ({
        ...cell,
        routes: cell.routes.map(route => {
          const kindLabel = route.kind === 'activity' ? 'Activity' : 'Route';
          const action = manage ? 'Manage ' + kindLabel.toLowerCase() : kindLabel;
          const name = `${action} delivery from ${row.sourceLabel} to ${cell.destinationLabel}`;
          const stateLabel = showState ? routeStateLabel(route) : null;

          return {
            route,
            kindLabel,
            stateLabel,
            accessibleName: stateLabel ? `${name}, ${stateLabel}` : name,
          };
        }),
      })),
    }));
  });

  selectRoute(route: ProviderDataFlowMatrixRoute): void {
    if (!this.interactive()) {
      return;
    }

    this.routeSelect.emit(route);
  }
}
