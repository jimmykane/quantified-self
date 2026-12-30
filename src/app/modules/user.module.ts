import { DeferredLoadErrorComponent } from '../components/shared/deferred-load-error/deferred-load-error.component';
import { CompactSelectComponent } from '../components/shared/compact-select/compact-select.component';
import { WorkoutPowerSettingsComponent } from '../components/workout-power/workout-power-settings.component';
import { PushNotificationSettingsComponent } from '../components/push-notification-settings/push-notification-settings.component';
import { TrainingLoadSettingsComponent } from '../components/training-load/training-load-settings.component';
import { NgModule } from '@angular/core';
import { MaterialModule } from './material.module';
import { SharedModule } from './shared.module';
import { CommonModule } from '@angular/common';
import { UserRoutingModule } from '../user.routing.module';
import { UserComponent } from '../components/user/user.component';
import { UserActionsComponent } from '../components/user-actions/user.actions.component';
import { UserSettingsComponent } from '../components/user-settings/user-settings.component';



@NgModule({
    imports: [
        CommonModule,
        DeferredLoadErrorComponent,
        CompactSelectComponent,
        PushNotificationSettingsComponent,
        TrainingLoadSettingsComponent,
        WorkoutPowerSettingsComponent,
        SharedModule,
        MaterialModule,
        UserRoutingModule,
    ],
    exports: [],
    declarations: [
        UserComponent,
        UserActionsComponent,
        UserSettingsComponent,

    ],
    providers: []
})



export class UserModule { }
