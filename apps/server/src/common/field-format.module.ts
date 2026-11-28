import { Global, Module } from '@nestjs/common';
import { FieldFormatService } from './field-format.service';

/** 全局占位符格式化服务：批量渲染 / 小程序请柬页共用同一份注册表映射缓存。 */
@Global()
@Module({
  providers: [FieldFormatService],
  exports: [FieldFormatService],
})
export class FieldFormatModule {}
