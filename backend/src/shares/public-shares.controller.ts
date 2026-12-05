import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CurrentVisitor } from '../common/decorators/current-visitor.decorator.js';
import { ErrorResponseDto } from '../common/dto/error-response.dto.js';
import { ResponseDto } from '../common/dto/response.dto.js';
import { sendStoredFile } from '../common/http/send-stored-file.js';
import {
  PUBLIC_LINK_CACHE_CONTROL,
  SHARE_CONTENT_THROTTLE_LIMIT,
  SHARE_CONTENT_THROTTLE_TTL_MS,
  SHARE_DOWNLOAD_THROTTLE_LIMIT,
  SHARE_DOWNLOAD_THROTTLE_TTL_MS,
  SHARE_VIEW_THROTTLE_LIMIT,
  SHARE_VIEW_THROTTLE_TTL_MS,
} from '../common/variables.global.js';
import type { Visitor } from '../common/visitor.js';
import type {
  PublicShareResponseDto,
  ShareDownloadResponseDto,
} from './dto/out/public-share-response.dto.js';
import { ShareContentExceptionFilter } from './filter/share-content.exception.filter.js';
import { SharesExceptionFilter } from './filter/shares.exception.filter.js';
import { SharesMapper } from './mapper/shares.mapper.js';
import { PublicSharesService } from './services/public-shares.service.js';

const VIEW_THROTTLE = {
  default: {
    limit: SHARE_VIEW_THROTTLE_LIMIT,
    ttl: SHARE_VIEW_THROTTLE_TTL_MS,
  },
};

const DOWNLOAD_THROTTLE = {
  default: {
    limit: SHARE_DOWNLOAD_THROTTLE_LIMIT,
    ttl: SHARE_DOWNLOAD_THROTTLE_TTL_MS,
  },
};

const CONTENT_THROTTLE = {
  default: {
    limit: SHARE_CONTENT_THROTTLE_LIMIT,
    ttl: SHARE_CONTENT_THROTTLE_TTL_MS,
  },
};

@ApiTags('Public shares')
@Controller('public/shares')
@UseFilters(SharesExceptionFilter)
export class PublicSharesController {
  private readonly logger = new Logger(PublicSharesController.name);

  constructor(private readonly publicShares: PublicSharesService) {}

  @Get(':id')
  @Throttle(VIEW_THROTTLE)
  @Header('Cache-Control', PUBLIC_LINK_CACHE_CONTROL)
  @ApiOperation({ summary: 'Aperçu public d’un partage (fichiers prêts)' })
  @ApiNotFoundResponse({
    description: 'Partage inconnu, désactivé, supprimé ou sans fichier prêt.',
    type: ErrorResponseDto,
  })
  @ApiGoneResponse({
    description: 'Partage expiré ou téléchargements épuisés.',
    type: ErrorResponseDto,
  })
  @ApiTooManyRequestsResponse({ description: 'Trop de requêtes.' })
  async view(
    @Param('id') id: string,
    @CurrentVisitor() visitor: Visitor,
  ): Promise<ResponseDto<PublicShareResponseDto>> {
    return SharesMapper.toPublicResponse(
      await this.publicShares.view(id, visitor),
    );
  }

  @Post(':id/files/:fileId/download')
  @HttpCode(HttpStatus.OK)
  @Throttle(DOWNLOAD_THROTTLE)
  @Header('Cache-Control', PUBLIC_LINK_CACHE_CONTROL)
  @ApiOperation({
    summary: 'URL de téléchargement à jeton court (jeton Turnstile)',
  })
  @ApiBadRequestResponse({
    description: 'Corps invalide ou défi Turnstile refusé.',
    type: ErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Partage ou fichier inconnu.',
    type: ErrorResponseDto,
  })
  @ApiGoneResponse({
    description: 'Partage expiré ou téléchargements épuisés.',
    type: ErrorResponseDto,
  })
  @ApiTooManyRequestsResponse({ description: 'Trop de téléchargements.' })
  async download(
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Body() body: unknown,
    @CurrentVisitor() visitor: Visitor,
  ): Promise<ResponseDto<ShareDownloadResponseDto>> {
    return SharesMapper.toDownloadResponse(
      await this.publicShares.download(id, fileId, body, visitor),
    );
  }

  @Get(':id/files/:fileId/content')
  @Throttle(CONTENT_THROTTLE)
  @UseFilters(ShareContentExceptionFilter)
  @ApiOperation({
    summary: 'Contenu d’un fichier, avec le jeton du POST de téléchargement',
  })
  @ApiForbiddenResponse({
    description: 'Jeton absent, falsifié, expiré ou d’un autre fichier.',
    type: ErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Partage ou fichier inconnu, désactivé, supprimé ou déplacé.',
    type: ErrorResponseDto,
  })
  @ApiBadGatewayResponse({
    description: 'Stockage injoignable.',
    type: ErrorResponseDto,
  })
  @ApiTooManyRequestsResponse({ description: 'Trop de requêtes.' })
  async content(
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Query('token') token: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const content = await this.publicShares.openContent(id, fileId, token);
    await sendStoredFile(req, res, {
      file: content.descriptor,
      openStream: content.openStream,
      logStreamFailure: (reason) =>
        this.logger.warn(`Share content stream failed: ${reason}`),
    });
  }
}
