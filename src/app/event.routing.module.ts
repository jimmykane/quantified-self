import { NgModule } from '@angular/core';
import { Routes, RouterModule } from '@angular/router';
import { EventCardComponent } from './components/event/event.card.component';
import { eventResolver } from './resolvers/event.resolver';


export const eventRoutes: Routes = [
  {
    path: '',
    component: EventCardComponent,
    runGuardsAndResolvers: (previous, next) => {
      // An explicit App Link can reopen the same Activity; check access again instead of reusing its data.
      const path = (route: typeof next) => route.pathFromRoot.flatMap(node => node.url.map(segment => segment.toString())).join('/');

      if (path(previous) !== path(next)) return true;

      return next.parent?.data['shareKind'] === 'event'
        && previous.fragment === next.fragment
        && JSON.stringify(previous.queryParams) === JSON.stringify(next.queryParams);
    },
    resolve: {
      event: eventResolver
    }
  }
];

@NgModule({
  imports: [RouterModule.forChild(eventRoutes)],
  exports: [RouterModule]
})
export class EventRoutingModule { }
