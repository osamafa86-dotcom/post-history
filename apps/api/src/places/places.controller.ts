import { Controller, Get, Headers, Module, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { components } from '../generated/api';
import { Roles } from '../identity/principal';
import { ifNoneMatchSatisfied, places } from './places';

type Places = components['schemas']['Places'];

/**
 * `GET /places` (listPlaces، ADR 0126): الوثيقة كما في ملف العقد لكل دور مصادَق. العميل يحفظ آخر رد بوسمه ويسأل بـ `If-None-Match`،
 * فيرد 304 بلا جسم ما دام الملف لم يتغيّر. `Cache-Control: no-store` العام على /v1 يبقى: الحفظ في العميل نفسه بوسمه، لا في ذاكرة
 * HTTP مؤقتة (متصفح أو وكيل أو حافة).
 */
@Controller()
export class PlacesController {
  @Get('places')
  @Roles('authenticated')
  list(@Res({ passthrough: true }) res: Response, @Headers('if-none-match') ifNoneMatch?: string): Places | undefined {
    const { document, etag } = places();
    res.setHeader('ETag', etag);
    if (ifNoneMatchSatisfied(ifNoneMatch, etag)) {
      res.status(304);
      return undefined;
    }
    return document;
  }
}

@Module({ controllers: [PlacesController] })
export class PlacesModule {}
