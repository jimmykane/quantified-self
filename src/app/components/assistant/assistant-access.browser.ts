import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { Auth } from '../../firebase/auth';
import { AppHapticsService } from '../../services/app.haptics.service';
import { AppUserSettingsQueryService } from '../../services/app.user-settings-query.service';
import { AssistantQuotaService } from '../../services/assistant-quota.service';
import { AssistantService } from '../../services/assistant.service';
import { PlanGenerationService } from '../../services/plan-generation.service';
import { AssistantPageComponent } from './assistant-page.component';

const access = new URLSearchParams(location.search).get('access');
const all = access === 'all';

bootstrapApplication(AssistantPageComponent, {
  providers: [
    provideHttpClient(),
    provideRouter([]),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-rounded' } },
    { provide: Auth, useValue: { currentUser: { uid: 'assistant-layout' } } },
    { provide: AppHapticsService, useValue: {} },
    { provide: AppUserSettingsQueryService, useValue: { unitSettings: signal({}) } },
    { provide: PlanGenerationService, useValue: { take: () => null } },
    { provide: AssistantQuotaService, useValue: { loadQuotaStatus: async () => null } },
    { provide: AssistantService, useValue: {
      getConversationState: async () => ({
        conversation: null,
        pendingRequestId: null,
        trainingPlansEnabled: true,
        trainingPlanChangesEnabled: access !== 'read',
        trainingDeliveryEnabled: all,
        locationAccess: all ? 'precise_activity' : 'coordinate_free',
        trainingThresholdsEnabled: all,
        timelineNotesEnabled: all,
        timelineNoteChangesEnabled: all,
        activityTagChangesEnabled: all,
      }),
    } },
  ],
}).catch(error => console.error(error));
