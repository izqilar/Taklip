import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiController, AiProvidersAdminController } from './ai.controller';
import { AiRolesService } from './ai-roles.service';
import { AiRolesController } from './ai-roles.controller';

@Module({
  controllers: [AiController, AiProvidersAdminController, AiRolesController],
  providers: [AiService, AiRolesService],
  exports: [AiService],
})
export class AiModule {}
