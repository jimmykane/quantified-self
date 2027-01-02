import { PageHeaderComponent } from '../components/shared/page-header/page-header.component';
import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { PoliciesComponent } from '../components/policies/policies.component';
import { PoliciesRoutingModule } from '../policies.routing.module';

@NgModule({
  imports: [
    PageHeaderComponent,
    CommonModule,
    MatCardModule,
    MatIconModule,
    PoliciesRoutingModule,
  ],
  declarations: [PoliciesComponent],
})
export class PoliciesModule {}
