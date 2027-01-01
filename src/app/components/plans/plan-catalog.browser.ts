import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { Auth } from 'app/firebase/auth';
import { SharedModule } from '../../modules/shared.module';
import { AppFunctionsService } from '../../services/app.functions.service';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppUserService } from '../../services/app.user.service';
import { PlanCatalogComponent } from './plan-catalog.component';

const user = { uid: 'synthetic-plan-catalog-user' };

@Component({
  selector: 'app-plan-catalog-browser',
  standalone: true,
  imports: [PlanCatalogComponent, SharedModule],
  template: '<app-plan-catalog />',
})
class PlanCatalogBrowserFixture {}

bootstrapApplication(PlanCatalogBrowserFixture, {
  providers: [
    provideAnimations(), provideRouter([]),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: Auth, useValue: { currentUser: user } },
    { provide: AppUserService, useValue: { user: signal(user) } },
    { provide: AppFunctionsService, useValue: { call: () => { throw new Error('Browser fixture must not call the backend'); } } },
    { provide: AppHapticsService, useValue: { selection: () => undefined, success: () => undefined, error: () => undefined } },
  ],
}).catch(error => console.error(error));
