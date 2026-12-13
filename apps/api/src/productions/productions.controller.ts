import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { validateBody, validateQuery } from '../common/contract';
import { ApiError } from '../common/errors';
import type { components } from '../generated/api';
import { Roles } from '../identity/principal';
import { ProductionsService } from './productions.service';

/**
 * «المسودة الآلية» (ADR 0127) خلف PRODUCTION_DRAFTS_ENABLED: مطفأة = النقاط 404. الأدوار كما في x-roles بالعقد (المنتج والمشرف ورئيس
 * التحرير؛ لا مدير النظام)، والنطاق في طبقة الاستعلام. لا قص ولا ترتيب ولا خط زمني («لا محرر»): الطلب قالب ومدة، والقرار اعتماد أو رفض.
 */
@Controller('materials')
export class ProductionsController {
  constructor(
    private readonly productions: ProductionsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get(':id/production-drafts')
  @Roles('supervisor', 'producer', 'editor_in_chief')
  list(@Param('id') id: string, @Query() query: Record<string, unknown>, @Req() req: Request) {
    this.enabled();
    const q = validateQuery<{ limit?: number }>('/materials/{id}/production-drafts', 'get', query);
    return this.productions.list(req.principal!, id, q.limit);
  }

  @Post(':id/production-drafts')
  @HttpCode(202)
  @Roles('supervisor', 'producer', 'editor_in_chief')
  request(@Param('id') id: string, @Body() body: unknown, @Req() req: Request): Promise<components['schemas']['ProductionDraft']> {
    this.enabled();
    return this.productions.request(req.principal!, id, validateBody('/materials/{id}/production-drafts', 'post', body));
  }

  @Get(':id/production-drafts/:productionId')
  @Roles('supervisor', 'producer', 'editor_in_chief')
  get(@Param('id') id: string, @Param('productionId') productionId: string, @Req() req: Request): Promise<components['schemas']['ProductionDraftDetail']> {
    this.enabled();
    return this.productions.get(req.principal!, id, productionId);
  }

  @Post(':id/production-drafts/:productionId/decision')
  @HttpCode(200)
  @Roles('supervisor', 'producer', 'editor_in_chief')
  decide(@Param('id') id: string, @Param('productionId') productionId: string, @Body() body: unknown, @Req() req: Request): Promise<components['schemas']['ProductionDraftDetail']> {
    this.enabled();
    return this.productions.decide(req.principal!, id, productionId, validateBody('/materials/{id}/production-drafts/{production_id}/decision', 'post', body));
  }

  private enabled(): void {
    if (!this.config.PRODUCTION_DRAFTS_ENABLED) throw ApiError.notFound();
  }
}
