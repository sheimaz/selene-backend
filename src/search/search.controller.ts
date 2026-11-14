import { Controller, Get, Query } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';

import {
  CATEGORIES,
  type Category,
  type SearchResponse,
} from './search.schema.js';
import { SearchService } from './search.service.js';

/** "a, b,c" -> ["a","b","c"]; also accepts repeated params (?stores=a&stores=b). */
const toList = ({ value }: { value: unknown }): string[] => {
  const parts: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return parts
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean);
};

class SearchQueryDto {
  @IsString()
  @Length(2, 200)
  q: string;

  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @Length(1, 40, { each: true })
  stores?: string[];

  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsIn(CATEGORIES, { each: true })
  categories?: Category[];

  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  sizes?: string[];
}

@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  /** GET /search?q=jacket&stores=Zara,Bershka&categories=outerwear&sizes=M,L */
  @Get()
  search(@Query() dto: SearchQueryDto): Promise<SearchResponse> {
    return this.searchService.search(dto.q.trim(), {
      stores: dto.stores ?? [],
      categories: dto.categories ?? [],
      sizes: dto.sizes ?? [],
    });
  }
}
