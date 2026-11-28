/**
 * 首页（对标 PC mockup 布局）— 首屏：全屏宽横幅 + 引导 + 搜索；二屏：场景模板；服务商专区；多列页脚
 */
import { useEffect, useState, useCallback, useMemo } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, type TemplateListItem } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import TemplateCard from '@/components/TemplateCard';
import SiteFooter from '@/components/SiteFooter';
import ProviderSection from '@/components/ProviderSection';
import { ALL_TAB, TEMPLATE_CATEGORIES, categoryI18nKey } from '@/categories';

// 轮播图的语言无关装饰信息（副标题为英文品牌标语，图标为 emoji）；eyebrow/title 取自 i18n
// bg/fg/soft 为每帧独立的品牌色（用户指定三帧用三种不同底色），soft 用于浮层（胶囊/箭头/指示点）的半透明底色
const SLIDE_META = [
  { sub: 'YOU MUST MARRY ME TODAY', icon: '💒', bg: '#df8e0c', fg: '#FFFFFF', soft: 'rgba(255,255,255,0.18)' },
  { sub: 'PROFESSIONAL H5 MARKETING', icon: '🏢', bg: '#bcbc01', fg: '#1F2937', soft: 'rgba(31,41,55,0.15)' },
  { sub: 'SMART EVENT INVITATION', icon: '📅', bg: '#01bc01', fg: '#FFFFFF', soft: 'rgba(255,255,255,0.18)' },
];

const GUIDE_CARDS = [
  { key: 'guide1', icon: '🎯' },
  { key: 'guide2', icon: '📱' },
  { key: 'guide3', icon: '⚡' },
  { key: 'guide4', icon: '🎁' },
];

export default function Home() {
  const { t } = useTranslation(['common', 'errors']);
  const navigate = useNavigate();
  const location = useLocation();
  const HOT_TAGS = (t('home.hotTags', { returnObjects: true }) as unknown as string[]) ?? [];
  const slideTexts = (t('home.slides', { returnObjects: true }) as unknown as { eyebrow: string; title: string }[]) ?? [];
  const SLIDES = slideTexts.map((s, i) => ({ ...s, ...SLIDE_META[i] }));
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [templates, setTemplates] = useState<TemplateListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [carouselHovered, setCarouselHovered] = useState(false);
  const [activeCategory, setActiveCategory] = useState<string>(ALL_TAB);
  const [search, setSearch] = useState('');

  useEffect(() => {
    api.listTemplates().then((list) => {
      setTemplates(list);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  // 自动轮播：显式暂停或鼠标悬停时停止推进（WCAG 2.2.2 可暂停）
  const carouselStopped = carouselPaused || carouselHovered;
  useEffect(() => {
    if (carouselStopped) return;
    const timer = setInterval(() => {
      setCurrentSlide((i) => (i + 1) % SLIDES.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [carouselStopped, SLIDES.length]);

  const handleUseTemplate = useCallback(
    async (templateId: string) => {
      if (!isAuthenticated) {
        navigate('/login', { state: { from: location.pathname + location.search } });
        return;
      }
      try {
        const project = await api.useTemplate(templateId);
        navigate(`/editor/${project.id}`);
      } catch {
        alert(t('errors:error.useTemplateFailed'));
      }
    },
    [isAuthenticated, navigate, location, t],
  );

  const filteredTemplates = useMemo(() => {
    let list = templates;
    if (activeCategory !== ALL_TAB) {
      list = list.filter((tp) => tp.category === activeCategory);
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((tp) => tp.name.toLowerCase().includes(q) || tp.category.toLowerCase().includes(q));
    }
    return list;
  }, [templates, activeCategory, search]);

  return (
    <div className="min-h-full bg-white text-gray-900">
      {/* 首屏：红色背景包裹导航 + 全屏宽横幅 + 引导 + 搜索 */}
      <div className="relative bg-[#D24830]">
        {/* 装饰背景 */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden opacity-20">
          <div className="absolute -left-20 top-10 h-64 w-64 rounded-full bg-yellow-300 blur-3xl" />
          <div className="absolute right-10 top-20 h-48 w-48 rounded-full bg-orange-300 blur-3xl" />
          <div className="absolute bottom-40 left-1/3 h-56 w-56 rounded-full bg-red-300 blur-3xl" />
        </div>

        {/* 全屏宽横幅（Banner）：突破 max-w 容器，铺满视口宽度；高度压缩以完整展示首屏 */}
        <section
          className="relative w-full"
          aria-roledescription="carousel"
          aria-label={t('common:home.carouselLabel', { defaultValue: '精选模板轮播' })}
          onMouseEnter={() => setCarouselHovered(true)}
          onMouseLeave={() => setCarouselHovered(false)}
          onFocusCapture={() => setCarouselHovered(true)}
          onBlurCapture={() => setCarouselHovered(false)}
        >
          <div
            className="relative overflow-hidden bg-black/10"
            aria-live={carouselStopped ? 'polite' : 'off'}
            aria-atomic="true"
          >
            <div
              className="flex transition-transform duration-700 ease-out motion-reduce:transition-none"
              style={{ transform: `translateX(-${currentSlide * 100}%)` }}
            >
              {SLIDES.map((slide) => (
                <div
                  key={slide.eyebrow}
                  className="relative flex w-full flex-shrink-0 flex-col items-center justify-center px-6 py-[118px] text-center md:py-[126px]"
                  style={{ backgroundColor: slide.bg, color: slide.fg }}
                >
                  <div className="mb-4 text-4xl md:text-5xl">{slide.icon}</div>
                  <div
                    className="mb-4 rounded-full border px-3 py-0.5 text-xs font-medium backdrop-blur"
                    style={{ background: slide.soft, borderColor: slide.soft }}
                  >
                    {slide.eyebrow}
                  </div>
                  <h1 className="mb-1 text-3xl font-extrabold tracking-wide md:text-4xl">{slide.title}</h1>
                  <p className="text-sm tracking-wider opacity-80">{slide.sub}</p>
                  {/* CTA（参照 PC mockup 双按钮） */}
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                    <Link
                      to="/templates"
                      className="rounded-full bg-white px-6 py-2 text-sm font-bold text-[#D24830] shadow-lg transition hover:bg-gray-100"
                    >
                      {t('common:button.browseTemplates')}
                    </Link>
                    <Link
                      to="/find-services"
                      className="rounded-full border px-6 py-2 text-sm font-bold backdrop-blur transition hover:opacity-90"
                      style={{ background: slide.soft, borderColor: slide.soft }}
                    >
                      {t('common:nav.findServices')}
                    </Link>
                  </div>
                </div>
              ))}
            </div>

            {/* 左右切换箭头 */}
            <button
              type="button"
              onClick={() => setCurrentSlide((i) => (i - 1 + SLIDES.length) % SLIDES.length)}
              className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full p-2 backdrop-blur transition hover:opacity-90"
              style={{ background: SLIDES[currentSlide].soft, color: SLIDES[currentSlide].fg }}
              aria-label={t('common:button.prevPage')}
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => setCurrentSlide((i) => (i + 1) % SLIDES.length)}
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-2 backdrop-blur transition hover:opacity-90"
              style={{ background: SLIDES[currentSlide].soft, color: SLIDES[currentSlide].fg }}
              aria-label={t('common:button.nextPage')}
            >
              ›
            </button>

            {/* 指示器 */}
            <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-2">
              {SLIDES.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setCurrentSlide(i)}
                  className="h-2 rounded-full transition-all"
                  style={{ background: i === currentSlide ? SLIDES[currentSlide].fg : SLIDES[currentSlide].soft, width: i === currentSlide ? 24 : 8 }}
                  aria-label={t('common:home.slideIndex', { defaultValue: '第 {{index}} 张', index: i + 1 })}
                  aria-current={i === currentSlide}
                />
              ))}
              <button
                type="button"
                onClick={() => setCarouselPaused((p) => !p)}
                className="flex h-5 w-5 items-center justify-center rounded-full transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 motion-reduce:transition-none"
                style={{ background: SLIDES[currentSlide].soft, color: SLIDES[currentSlide].fg }}
                aria-label={carouselPaused
                  ? t('common:button.resumeCarousel', { defaultValue: '继续轮播' })
                  : t('common:button.pauseCarousel', { defaultValue: '暂停轮播' })}
                aria-pressed={carouselPaused}
              >
                {carouselPaused ? (
                  <svg viewBox="0 0 16 16" className="h-2.5 w-2.5" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" /></svg>
                ) : (
                  <svg viewBox="0 0 16 16" className="h-2.5 w-2.5" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.5" width="3" height="11" rx="0.5" /><rect x="9.5" y="2.5" width="3" height="11" rx="0.5" /></svg>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* 核心引导区（banner 压缩出的 20px 以 pt-5 留白形式补在此处，位于引导卡上方） */}
        <section className="relative mx-auto max-w-7xl pt-5 px-4 pb-4">
          <div className="grid gap-3 rounded-xl bg-white p-3 shadow-lg sm:grid-cols-2 lg:grid-cols-4">
            {GUIDE_CARDS.map((card) => (
              <div key={card.key} className="flex items-center gap-3 rounded-lg p-2 transition hover:bg-gray-50">
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-brand-50 text-xl">
                  {card.icon}
                </div>
                <div>
                  <h3 className="text-sm font-bold text-gray-900">{t(`common:home.${card.key}Title`)}</h3>
                  <p className="text-[11px] text-gray-500">{t(`common:home.${card.key}Desc`)}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 内容搜索区 */}
        <section className="relative mx-auto max-w-3xl px-4 pb-6">
          <div className="flex overflow-hidden rounded-full bg-white shadow-lg">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && navigate(`/templates?search=${encodeURIComponent(search)}`)}
              placeholder={t('common:home.searchPlaceholder')}
              className="flex-1 px-5 py-3 text-sm text-gray-700 outline-none"
            />
            <button
              type="button"
              onClick={() => navigate(`/templates?search=${encodeURIComponent(search)}`)}
              className="bg-emerald-500 px-7 text-sm font-medium text-white transition hover:bg-emerald-600"
            >
              {t('common:home.searchButton')}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-white/80">
            <span>{t('common:home.hotSearch')}：</span>
            {HOT_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => navigate(`/templates?search=${encodeURIComponent(tag)}`)}
                className="rounded-full border border-white/30 px-2 py-0.5 transition hover:bg-white/10"
              >
                {tag}
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* 第二屏：模板展示内容（场景标签 + 模板网格） */}
      <section className="mx-auto max-w-7xl px-6 py-12">
        {/* 分类标签（15 个一级分类平铺 + 全部） */}
        <div className="mb-8 flex flex-wrap gap-2 border-b border-gray-100 pb-4">
          <button
            key={ALL_TAB}
            onClick={() => setActiveCategory(ALL_TAB)}
            className={`rounded-sm px-5 py-2 text-sm font-medium transition ${
              activeCategory === ALL_TAB
                ? 'bg-emerald-500 text-white'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            {t('common:nav.allCategories')}
          </button>
          {TEMPLATE_CATEGORIES.map((c) => (
            <button
              key={c.slug}
              onClick={() => setActiveCategory(c.slug)}
              className={`rounded-sm px-5 py-2 text-sm font-medium transition ${
                activeCategory === c.slug
                  ? 'bg-emerald-500 text-white'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <span className="mr-1">{c.icon}</span>
              {t(categoryI18nKey(c.slug))}
            </button>
          ))}
        </div>

        {/* 模板网格 */}
        {loading ? (
          <div className="py-20 text-center text-gray-600">{t('common:status.loading')}</div>
        ) : filteredTemplates.length === 0 ? (
          <div className="py-20 text-center text-gray-600">{t('common:status.noTemplates')}</div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredTemplates.map((tpl) => (
              <TemplateCard key={tpl.id} template={tpl} onUse={handleUseTemplate} />
            ))}
          </div>
        )}
      </section>

      {/* 服务商专区（复用组件） */}
      <ProviderSection />

      {/* 页脚（多列结构，参照 PC mockup，沿用红色主题） */}
      <SiteFooter />
    </div>
  );
}
