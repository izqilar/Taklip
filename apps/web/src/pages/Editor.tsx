/**
 * 编辑器路由页 — 根据 URL 中的 projectId 从 API 加载作品，然后渲染 EditorApp
 */
import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/client';
import {useEditorStore} from '@h5design/editor';
import { EditorApp } from '@h5design/editor';
import type { Project } from '@h5design/core';
import { registerEditorServices } from '@/editorServices';
import GalleryModal from '@/user/GalleryModal';

// 本模块已被路由级懒加载（App.tsx 的 React.lazy），此处注册宿主服务实现：
// 模块求值早于组件渲染，保证 <EditorApp/> 挂载前服务已就绪，
// 同时把 @h5design/editor 的重量级代码限制在编辑器 chunk 内。
registerEditorServices();

export default function Editor() {
  const { t } = useTranslation(['common', 'errors']);
  const { projectId } = useParams<{ projectId: string }>();
  const loadProject = useEditorStore((s) => s.loadProject);
  const newProject = useEditorStore((s) => s.newProject);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!projectId) {
        newProject();
        setLoading(false);
        return;
      }

      try {
        const detail = await api.getProject(projectId);
        if (cancelled) return;

        // 冻结期作品**允许直接进入编辑**（产品决策）：批量生成期的编辑风险
        // （不改占位符 key 则重渲映射仍有效）已由作品列表「编辑提示」对话框警示，
        // 用户经「编辑」确认后才到达本页；保存/发布闸门已同步放宽。
        if (detail.schema) {
          // title 保真：早期作品 schema 内无 title 字段（title 只在 Project 列）。
          // 直接用 schema 会让 project.title 为 undefined，保存时 PUT title:undefined
          // 会先把库里的真实标题冲掉。这里用列值预填，编辑器保存时原样写回。
          const schemaWithTitle = {
            ...(detail.schema as Project),
            title: (detail.schema as Project).title ?? detail.title ?? '',
          };
          loadProject(schemaWithTitle, String(detail.id));
        } else {
          newProject();
        }
        setLoading(false);
      } catch (err) {
        console.error('Load project failed:', err);
        setError(t('errors:dashboard.loadProjectError'));
        setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [projectId, loadProject, newProject, t]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-gray-900 text-gray-400">
        {t('common:status.loadingProject')}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center bg-gray-900">
        <div className="text-center">
          <p className="mb-2 text-red-400">{error}</p>
          <Link to="/user/works" className="text-blue-400 hover:underline">
            {t('common:button.backToList')}
          </Link>
        </div>
      </div>
    );
  }

  // 终端用户（web）没有发布作品/发布为模板的权限：顶栏主按钮为「导出」，
  // 打开的对话框不含「立即发布」页签，只做图片 / 视频 / GIF 导出。
  return (
    <>
      <EditorApp exportOnly />
      {/* 编辑器内「图库选择器」弹窗：挂载即注册到 galleryPicker 桥，供内核 openAssetPicker 调用 */}
      <GalleryModal />
    </>
  );
}
