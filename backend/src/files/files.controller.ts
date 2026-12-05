import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ErrorResponseDto } from '../common/dto/error-response.dto.js';
import { ResponseDto } from '../common/dto/response.dto.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../common/strategies/jwt.strategy.js';
import type {
  FileDownloadResponseDto,
  FilesListResponseDto,
} from './dto/out/file-response.dto.js';
import { sendStoredFile } from '../common/http/send-stored-file.js';
import { FileContentExceptionFilter } from './filter/file-content.exception.filter.js';
import { FilesExceptionFilter } from './filter/files.exception.filter.js';
import { FilesMapper } from './mapper/files.mapper.js';
import { FilesAdminService } from './services/files-admin.service.js';

@ApiTags('Files')
@ApiCookieAuth()
@Controller('files')
@UseGuards(JwtAuthGuard)
@UseFilters(FilesExceptionFilter)
export class FilesController {
  private readonly logger = new Logger(FilesController.name);

  constructor(private readonly filesAdmin: FilesAdminService) {}

  @Get()
  @ApiOperation({
    summary: 'Lister les fichiers stockés, leur lien et la place occupée',
  })
  @ApiBadRequestResponse({
    description: 'Paramètre inconnu ou valeur autre que orphans=true.',
    type: ErrorResponseDto,
  })
  async list(
    @Query() query: unknown,
  ): Promise<ResponseDto<FilesListResponseDto>> {
    return FilesMapper.toListResponse(await this.filesAdmin.list(query));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Supprimer un fichier orphelin du stockage' })
  @ApiNoContentResponse({ description: 'Fichier supprimé.' })
  @ApiNotFoundResponse({
    description: 'Fichier inconnu ou déjà supprimé.',
    type: ErrorResponseDto,
  })
  @ApiConflictResponse({
    description: 'Le fichier appartient encore à un partage.',
    type: ErrorResponseDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'Stockage injoignable, le fichier reste en place.',
    type: ErrorResponseDto,
  })
  async remove(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.filesAdmin.remove(id, user.id);
  }

  @Post(':id/download')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'URL courte de téléchargement signée par un jeton (admin)',
  })
  @ApiNotFoundResponse({
    description: 'Fichier inconnu ou supprimé.',
    type: ErrorResponseDto,
  })
  @ApiConflictResponse({
    description: 'Le fichier n’est pas prêt.',
    type: ErrorResponseDto,
  })
  async download(
    @Param('id') id: string,
  ): Promise<ResponseDto<FileDownloadResponseDto>> {
    return FilesMapper.toDownloadResponse(
      await this.filesAdmin.createDownloadUrl(id),
    );
  }

  @Get(':id/content')
  @UseFilters(FileContentExceptionFilter)
  @ApiOperation({
    summary: 'Contenu d’un fichier, avec le jeton de POST /files/:id/download',
  })
  @ApiForbiddenResponse({
    description: 'Jeton absent, falsifié, expiré ou d’un autre fichier.',
    type: ErrorResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Fichier inconnu, supprimé ou absent du stockage.',
    type: ErrorResponseDto,
  })
  @ApiConflictResponse({
    description: 'Le fichier n’est pas prêt.',
    type: ErrorResponseDto,
  })
  @ApiBadGatewayResponse({
    description: 'Stockage injoignable.',
    type: ErrorResponseDto,
  })
  async content(
    @Param('id') id: string,
    @Query('token') token: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const content = await this.filesAdmin.openContent(id, token);
    await sendStoredFile(req, res, {
      file: content.descriptor,
      openStream: content.openStream,
      logStreamFailure: (reason) =>
        this.logger.warn(`File content stream failed: ${reason}`),
    });
  }
}
