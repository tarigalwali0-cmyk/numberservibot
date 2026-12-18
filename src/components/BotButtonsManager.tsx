import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronLeft,
  Columns2,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  Home,
  Layers,
  Link2,
  MessageSquareText,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import ConfirmModal from './ConfirmModal';
import type {
  BotButtonRowWidth,
  BotButtonStyle,
  BotButtonTargetType,
  BotMenuButtonRecord,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceRecord,
} from '../types';
import {
  BUILTIN_BUTTON_LABELS as BUILTIN_LABELS,
  DEFAULT_SUBMENU_PROMPT as DEFAULT_SUBMENU_PROMPT_TEXT,
  SMM_SOCIAL_SUBMENU_PRESETS,
} from '../../shared/botMenuTemplates';
import { formatUsdPrice } from '../../shared/currencies';
import {
  getTelegramButtonColorClasses,
  inferPreviewButtonStyle,
  REPLY_TEMPLATE_VARIABLES,
  renderClientServiceReply,
  simulateTelegramBotStep,
  validateBotButtonStructure,
} from '../utils/botStructureStudio';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  buttons: BotMenuButtonRecord[];
  services: ServiceRecord[];
  categories: CategoryRecord[];
  providers: ProviderDirectoryItem[];
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

const TARGET_TYPE_LABELS: Record<BotButtonTargetType, string> = {
  submenu: 'قائمة فرعية (تحتوي أزرار بالداخل)',
  service: 'ربط بخدمة محددة (مباشرة بدون قسم)',
  category: 'ربط بقسم اختبار (للإدارة فقط — مخفي عن المستخدمين)',
  provider: 'ربط بمزود API مباشر',
  text: 'رسالة نصية مخصصة',
  url: 'رابط خارجي (URL)',
  builtin: 'إجراء افتراضي بالبوت',
};

export const BotButtonsManager: React.FC<Props> = ({
  buttons,
  services,
  categories,
  providers,
  onRefresh,
  onNotify,
}) => {
  // Nested submenu drill-down state
  const [activeParentId, setActiveParentId] = useState<number | null>(null);
  const [parentPromptDraft, setParentPromptDraft] = useState<string>('');
  const [savingParentPrompt, setSavingParentPrompt] = useState(false);
  const [populatingPresets, setPopulatingPresets] = useState(false);
  const [confirmButton, setConfirmButton] = useState<BotMenuButtonRecord | null>(null);

  // Creation state
  const [label, setLabel] = useState('');
  const [targetType, setTargetType] = useState<BotButtonTargetType>('submenu');
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('all');
  const [targetValue, setTargetValue] = useState<string>('');
  const [replyMessage, setReplyMessage] = useState('');
  const [syncReplyToService, setSyncReplyToService] = useState(true);
  const [rowWidth, setRowWidth] = useState<BotButtonRowWidth>('full');
  const [buttonStyle, setButtonStyle] = useState<BotButtonStyle | ''>('');
  const [serviceLinkMode, setServiceLinkMode] = useState<'existing' | 'create_new'>('existing');
  const [newSvcName, setNewSvcName] = useState('');
  const [newSvcProviderId, setNewSvcProviderId] = useState<string>(
    () => providers[0]?.id ?? 'manual'
  );
  const [newSvcApiCode, setNewSvcApiCode] = useState('');
  const [newSvcPrice, setNewSvcPrice] = useState('1.00');
  const [newSvcMin, setNewSvcMin] = useState('1');
  const [newSvcMax, setNewSvcMax] = useState('1000');
  const [newSvcDescription, setNewSvcDescription] = useState('');
  const [serviceSearch, setServiceSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Interactive Telegram preview state
  const [previewCallback, setPreviewCallback] = useState<string>('main_menu');

  // List filters & maintenance state
  const [listSearch, setListSearch] = useState('');
  const [listTypeFilter, setListTypeFilter] = useState<'all' | BotButtonTargetType>('all');
  const [showAllLevelsInList, setShowAllLevelsInList] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [confirmResetDefaults, setConfirmResetDefaults] = useState(false);
  const [resettingDefaults, setResettingDefaults] = useState(false);
  const [bulkToggleTarget, setBulkToggleTarget] = useState<boolean | null>(null);
  const [bulkTogglingAll, setBulkTogglingAll] = useState(false);

  // Inline editing state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editCategoryFilter, setEditCategoryFilter] = useState<string>('all');
  const [editDraft, setEditDraft] = useState<{
    label: string;
    target_type: BotButtonTargetType;
    target_value: string;
    reply_message: string;
    parent_button_id: number | null;
    row_width: BotButtonRowWidth;
    button_style: BotButtonStyle;
  }>({
    label: '',
    target_type: 'service',
    target_value: '',
    reply_message: '',
    parent_button_id: null,
    row_width: 'full',
    button_style: 'success',
  });
  const [busyId, setBusyId] = useState<number | null>(null);

  // Batch service linking & database save state
  const [savingAllDatabase, setSavingAllDatabase] = useState(false);
  const [lastSavedSummary, setLastSavedSummary] = useState<string | null>(null);
  const [showBatchLinkPanel, setShowBatchLinkPanel] = useState(false);
  const [batchServiceSearch, setBatchServiceSearch] = useState('');
  const [batchCategoryFilter, setBatchCategoryFilter] = useState<string>('all');
  const [batchSelectedServiceIds, setBatchSelectedServiceIds] = useState<number[]>([]);
  const [batchRowWidth, setBatchRowWidth] = useState<BotButtonRowWidth>('full');
  const [linkingBatchServices, setLinkingBatchServices] = useState(false);

  const buttonMap = useMemo(() => new Map(buttons.map((b) => [b.id, b])), [buttons]);

  const activeParentButton = useMemo(
    () => (activeParentId != null ? buttonMap.get(activeParentId) ?? null : null),
    [activeParentId, buttonMap]
  );

  const breadcrumbPath = useMemo(() => {
    const chain: BotMenuButtonRecord[] = [];
    const seen = new Set<number>();
    let curr = activeParentButton;
    while (curr && !seen.has(curr.id)) {
      seen.add(curr.id);
      chain.unshift(curr);
      curr = curr.parent_button_id != null ? buttonMap.get(curr.parent_button_id) ?? null : null;
    }
    return chain;
  }, [activeParentButton, buttonMap]);

  const childrenCountMap = useMemo(() => {
    const counts = new Map<number, number>();
    for (const b of buttons) {
      if (b.parent_button_id != null) {
        counts.set(b.parent_button_id, (counts.get(b.parent_button_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [buttons]);

  const openSubmenuLevel = (nextParentId: number | null) => {
    setActiveParentId(nextParentId);
    setEditingId(null);
    setShowAllLevelsInList(false);
    setShowBatchLinkPanel(false);
    setBatchSelectedServiceIds([]);
    if (nextParentId != null) {
      const target = buttonMap.get(nextParentId);
      setParentPromptDraft(target?.reply_message || target?.target_value || DEFAULT_SUBMENU_PROMPT_TEXT);
      setPreviewCallback(`submenu_btn_${nextParentId}`);
    } else {
      setParentPromptDraft('');
      setPreviewCallback('main_menu');
    }
  };

  const filteredServices = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    return services.filter((s) => {
      if (selectedCategoryFilter !== 'all' && String(s.category_id) !== selectedCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.provider_name || '').toLowerCase().includes(q) ||
        (s.category_name || '').toLowerCase().includes(q) ||
        (s.api_service_id || '').toLowerCase().includes(q)
      );
    });
  }, [services, selectedCategoryFilter, serviceSearch]);

  const editFilteredServices = useMemo(() => {
    if (editCategoryFilter === 'all') return services;
    return services.filter((s) => String(s.category_id) === editCategoryFilter);
  }, [services, editCategoryFilter]);

  const validationReport = useMemo(
    () => validateBotButtonStructure({ buttons, services, categories, providers }),
    [buttons, services, categories, providers]
  );

  const issueCount = useMemo(
    () =>
      validationReport.checks.filter((check) =>
        check.issues.some((issue) => issue.level === 'error' || issue.code === 'DUPLICATE_CALLBACK')
      ).length,
    [validationReport]
  );

  const simulatedScreen = useMemo(
    () =>
      simulateTelegramBotStep(previewCallback, {
        buttons,
        services,
        categories,
        providers,
        asAdmin: false,
      }),
    [previewCallback, buttons, services, categories, providers]
  );

  const currentLevelButtons = useMemo(() => {
    const targetParent = activeParentButton ? activeParentButton.id : null;
    return buttons.filter((b) => (b.parent_button_id ?? null) === targetParent);
  }, [buttons, activeParentButton]);

  const filteredButtonsList = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    const source = showAllLevelsInList || q ? buttons : currentLevelButtons;
    return source.filter((btn) => {
      if (listTypeFilter !== 'all' && btn.target_type !== listTypeFilter) return false;
      if (!q) return true;
      return (
        btn.label.toLowerCase().includes(q) ||
        btn.target_value.toLowerCase().includes(q) ||
        (btn.reply_message || '').toLowerCase().includes(q)
      );
    });
  }, [buttons, currentLevelButtons, showAllLevelsInList, listSearch, listTypeFilter]);

  const selectedServicePreview =
    targetType === 'service'
      ? services.find((s) => String(s.id) === targetValue)
      : undefined;

  const selectedCategoryPreview =
    targetType === 'category'
      ? categories.find((c) => String(c.id) === targetValue)
      : undefined;

  const liveRenderedDraftReply = useMemo(() => {
    const template = targetType === 'text' ? targetValue : replyMessage;
    if (!template.trim()) return null;
    if (targetType === 'service' && serviceLinkMode === 'create_new') {
      const prov = providers.find((p) => p.id === newSvcProviderId);
      const parsedPrice = Number.parseFloat(newSvcPrice);
      return renderClientServiceReply(template, {
        serviceName: newSvcName.trim() || label.trim() || 'الخدمة الجديدة',
        categoryName: 'خدمة مباشرة',
        providerName: prov?.name || 'تنفيذ مباشر',
        description: newSvcDescription.trim() || 'تنفيذ تلقائي فوري',
        price: Number.isFinite(parsedPrice) ? parsedPrice : 1,
        minAmount: Number.parseInt(newSvcMin, 10) || 1,
        maxAmount: Number.parseInt(newSvcMax, 10) || 1000,
        balance: 25,
        userName: 'أحمد',
      });
    }
    if (targetType === 'service' && selectedServicePreview) {
      const cat =
        selectedServicePreview.category_id > 0
          ? categories.find((c) => c.id === selectedServicePreview.category_id)
          : undefined;
      return renderClientServiceReply(template, {
        serviceName: selectedServicePreview.name,
        categoryName: cat?.name || 'خدمة مباشرة',
        providerName: selectedServicePreview.provider_name || 'تنفيذ مباشر',
        description: selectedServicePreview.description,
        price: selectedServicePreview.price,
        minAmount: selectedServicePreview.min_amount,
        maxAmount: selectedServicePreview.max_amount,
        balance: 25,
        userName: 'أحمد',
      });
    }
    if (targetType === 'category' && selectedCategoryPreview) {
      return renderClientServiceReply(template, {
        serviceName: selectedCategoryPreview.name,
        categoryName: selectedCategoryPreview.name,
        description: selectedCategoryPreview.description,
        price: 0,
        balance: 25,
        userName: 'أحمد',
      });
    }
    return renderClientServiceReply(template, {
      serviceName: label || 'الخدمة المختارة',
      price: 1.5,
      balance: 25,
      userName: 'أحمد',
    });
  }, [
    targetType,
    targetValue,
    replyMessage,
    serviceLinkMode,
    newSvcName,
    newSvcProviderId,
    newSvcPrice,
    newSvcMin,
    newSvcMax,
    newSvcDescription,
    selectedServicePreview,
    selectedCategoryPreview,
    categories,
    providers,
    label,
  ]);

  const handleTargetTypeChange = (nextType: BotButtonTargetType) => {
    setTargetType(nextType);
    if (nextType === 'service') {
      const firstSvc = filteredServices[0] || services[0];
      setTargetValue(String(firstSvc?.id ?? ''));
      setReplyMessage(firstSvc?.reply_message || '');
      if (!firstSvc) {
        setServiceLinkMode('create_new');
      }
    } else if (nextType === 'category') {
      setTargetValue(String(categories[0]?.id ?? ''));
      setReplyMessage('');
    } else if (nextType === 'provider') {
      setTargetValue(providers[0]?.id ?? 'herosms');
      setReplyMessage('');
    } else if (nextType === 'builtin') {
      setTargetValue('herosms_apps_p_0');
      setReplyMessage('');
    } else {
      setTargetValue('');
      setReplyMessage('');
    }
  };

  const handleCategoryFilterChange = (catIdStr: string) => {
    setSelectedCategoryFilter(catIdStr);
    const matching =
      catIdStr === 'all'
        ? services
        : services.filter((s) => String(s.category_id) === catIdStr);
    if (matching.length > 0 && !matching.some((s) => String(s.id) === targetValue)) {
      setTargetValue(String(matching[0].id));
      if (matching[0].reply_message) {
        setReplyMessage(matching[0].reply_message);
      }
    }
  };

  const appendVariableToCreateReply = (token: string) => {
    if (targetType === 'text') {
      setTargetValue((prev) => (prev ? `${prev} ${token}` : token));
    } else {
      setReplyMessage((prev) => (prev ? `${prev} ${token}` : token));
    }
  };

  const describeTarget = (btn: BotMenuButtonRecord): string => {
    if (btn.target_type === 'submenu') {
      const childCount = childrenCountMap.get(btn.id) ?? 0;
      const snippet = btn.target_value.length > 48 ? `${btn.target_value.slice(0, 48)}...` : btn.target_value;
      return `قائمة فرعية (${childCount} زر بالداخل) — ${snippet}`;
    }
    if (btn.target_type === 'service') {
      const svc = services.find((s) => String(s.id) === btn.target_value);
      if (!svc) return `خدمة محذوفة (#${btn.target_value})`;
      return `${svc.name} ($${formatUsdPrice(svc.price)}${svc.provider_name ? ` • ${svc.provider_name}` : ''})`;
    }
    if (btn.target_type === 'category') {
      const cat = categories.find((c) => String(c.id) === btn.target_value);
      if (!cat) return `قسم محذوف (#${btn.target_value})`;
      const count = services.filter((s) => s.category_id === cat.id && s.is_active).length;
      return `${cat.icon} ${cat.name} (${count} خدمة نشطة)`;
    }
    if (btn.target_type === 'provider') {
      const prov = providers.find((p) => p.id === btn.target_value);
      return prov ? `مزود API: ${prov.name}` : `مزود: ${btn.target_value}`;
    }
    if (btn.target_type === 'url') {
      return `رابط: ${btn.target_value}`;
    }
    if (btn.target_type === 'text') {
      const snippet =
        btn.target_value.length > 52 ? `${btn.target_value.slice(0, 52)}...` : btn.target_value;
      return `رسالة نصية: ${snippet}`;
    }
    return `إجراء افتراضي: ${BUILTIN_LABELS[btn.target_value] || btn.target_value}`;
  };

  const handleSaveParentPrompt = async () => {
    if (!activeParentButton) return;
    const clean = parentPromptDraft.trim() || DEFAULT_SUBMENU_PROMPT_TEXT;
    setSavingParentPrompt(true);
    try {
      await api.updateBotButton(activeParentButton.id, {
        target_type: 'submenu',
        target_value: clean,
        reply_message: clean,
      });
      await onRefresh();
      onNotify(`تم حفظ رسالة القائمة الفرعية «${activeParentButton.label}».`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ رسالة القائمة.', 'error');
    } finally {
      setSavingParentPrompt(false);
    }
  };

  const handlePopulateSmmPresets = async () => {
    if (!activeParentButton) return;
    setPopulatingPresets(true);
    try {
      const batchItems = SMM_SOCIAL_SUBMENU_PRESETS.map((preset) => ({
        label: preset.label,
        target_type: 'submenu' as const,
        target_value: preset.prompt,
        reply_message: preset.prompt,
        parent_button_id: activeParentButton.id,
        row_width: 'full' as const,
        is_active: true,
      }));
      const res = await api.createBotButtonsBatch(batchItems, activeParentButton.id);
      await onRefresh();
      setPreviewCallback(`submenu_btn_${activeParentButton.id}`);
      if (res.addedCount === 0) {
        onNotify('جميع أقسام السوشيال الشهيرة مضافة بالفعل داخل هذا الزر.', 'info');
      } else {
        onNotify(
          `تمت إضافة ${res.addedCount} خيار فرعي بنجاح داخل «${activeParentButton.label}»! يمكنك الدخول لكل قسم لربطه بخدماته.`,
          'success'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الأقسام الجاهزة.', 'error');
    } finally {
      setPopulatingPresets(false);
    }
  };

  const handleCreateButton = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) {
      onNotify('يرجى إدخال اسم الزر الجديد.', 'warning');
      return;
    }

    const isInlineCreateService =
      targetType === 'service' && serviceLinkMode === 'create_new';

    if (targetType !== 'submenu' && !isInlineCreateService && !targetValue.trim()) {
      onNotify('يرجى تحديد الخدمة أو الوجهة المرتبطة بالزر.', 'warning');
      return;
    }

    if (isInlineCreateService) {
      const parsedPrice = Number.parseFloat(newSvcPrice);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
        onNotify('يرجى إدخال سعر صحيح للخدمة الجديدة.', 'warning');
        return;
      }
    }

    setSubmitting(true);
    try {
      let resolvedTargetValue = targetValue.trim();

      if (targetType === 'submenu') {
        resolvedTargetValue = resolvedTargetValue || DEFAULT_SUBMENU_PROMPT_TEXT;
      } else if (isInlineCreateService) {
        const parsedPrice = Number.parseFloat(newSvcPrice);
        const selectedProv = providers.find((p) => p.id === newSvcProviderId);
        const resolvedApiType = selectedProv ? selectedProv.category : 'manual';
        const resolvedProviderName = selectedProv ? selectedProv.name : 'تنفيذ مباشر';
        const minAmt =
          resolvedApiType === 'smm'
            ? Math.max(1, Number.parseInt(newSvcMin, 10) || 10)
            : 1;
        const maxAmt =
          resolvedApiType === 'smm'
            ? Math.max(minAmt, Number.parseInt(newSvcMax, 10) || 10000)
            : 1;
        const cleanReplyForSvc = replyMessage.trim() || null;

        const svcRes = await api.addService({
          categoryId: 0,
          name: newSvcName.trim() || label.trim(),
          description: newSvcDescription.trim() || 'تنفيذ تلقائي فوري',
          price: parsedPrice,
          minAmount: minAmt,
          maxAmount: maxAmt,
          apiType: resolvedApiType,
          providerName: resolvedProviderName,
          apiServiceId: newSvcApiCode.trim() || null,
          reply_message: cleanReplyForSvc,
        });
        resolvedTargetValue = String(svcRes.service.id);
      }

      const cleanReply =
        targetType === 'submenu'
          ? resolvedTargetValue
          : targetType === 'text'
            ? null
            : replyMessage.trim() || null;

      const parentIdForNew = activeParentButton ? activeParentButton.id : null;
      const createdRes = await api.createBotButton({
        label: label.trim(),
        target_type: targetType,
        target_value: resolvedTargetValue,
        reply_message: cleanReply,
        parent_button_id: parentIdForNew,
        row_width: rowWidth,
        ...(buttonStyle ? { button_style: buttonStyle } : {}),
      });

      if (
        targetType === 'service' &&
        !isInlineCreateService &&
        syncReplyToService &&
        cleanReply
      ) {
        const svcId = Number.parseInt(resolvedTargetValue, 10);
        if (Number.isFinite(svcId) && svcId > 0) {
          await api.updateService(svcId, { reply_message: cleanReply });
        }
      }

      setLabel('');
      setReplyMessage('');
      setButtonStyle('');
      if (isInlineCreateService) {
        setNewSvcName('');
        setNewSvcApiCode('');
        setNewSvcDescription('');
        setTargetValue(resolvedTargetValue);
      } else if (targetType === 'text' || targetType === 'url' || targetType === 'submenu') {
        setTargetValue('');
      }
      await onRefresh();
      setPreviewCallback(parentIdForNew != null ? `submenu_btn_${parentIdForNew}` : 'main_menu');
      onNotify(
        isInlineCreateService
          ? `تم إنشاء الخدمة «${newSvcName.trim() || createdRes.button.label}» وربطها بالزر بنجاح!`
          : targetType === 'submenu'
            ? `تم إنشاء القائمة الفرعية «${createdRes.button.label}» بنجاح! اضغط على «إضافة خيارات بالداخل» لبناء الأزرار بداخلها.`
            : parentIdForNew != null
              ? `تمت إضافة الخيار «${createdRes.button.label}» داخل «${activeParentButton?.label}» بنجاح.`
              : 'تمت إضافة الزر وربطه بنجاح.',
        'success',
        {
          title: 'تم تحديث هيكلة البوت',
        }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الزر.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClearAllButtons = async () => {
    setClearingAll(true);
    try {
      const res = await api.clearAllBotButtons();
      setConfirmClearAll(false);
      setActiveParentId(null);
      setEditingId(null);
      setPreviewCallback('main_menu');
      await onRefresh();
      onNotify(
        `تم إلغاء جميع الأزرار (${res.deletedCount} زر) — البوت جاهز الآن لبناء الأزرار خطوة بخطوة من الصفر.`,
        'info',
        { title: 'البدء من الصفر' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حذف الأزرار.', 'error');
    } finally {
      setClearingAll(false);
    }
  };

  const handleCleanupButtons = async () => {
    setCleaningUp(true);
    try {
      const res = await api.cleanupBotButtons();
      await onRefresh();
      if (res.removedDuplicates === 0 && res.removedOrphans === 0) {
        onNotify('هيكلة الأزرار نظيفة بالكامل — لا توجد أزرار مكررة أو روابط معطوبة.', 'success');
      } else {
        onNotify(
          `تم تنظيف الهيكلة: إزالة ${res.removedDuplicates} زر مكرر و ${res.removedOrphans} زر معطوب.`,
          'success',
          { title: 'تم تنظيف أزرار البوت' }
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تنظيف الأزرار.', 'error');
    } finally {
      setCleaningUp(false);
    }
  };

  const handleBulkToggleAllButtons = async () => {
    if (bulkToggleTarget === null) return;
    const nextActive = bulkToggleTarget;
    setBulkToggleTarget(null);
    setBulkTogglingAll(true);
    try {
      await api.bulkToggleAllBotButtons(nextActive);
      await onRefresh();
      onNotify(
        nextActive
          ? `تم تفعيل وإظهار جميع أزرار البوت (${buttons.length} زر) بنجاح.`
          : `تم تعطيل وإخفاء جميع أزرار البوت (${buttons.length} زر) دفعة واحدة.`,
        nextActive ? 'success' : 'info',
        { title: nextActive ? 'تفعيل جميع الأزرار' : 'تعطيل جميع الأزرار' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث حالة جميع الأزرار.', 'error');
    } finally {
      setBulkTogglingAll(false);
    }
  };

  const alreadyLinkedServiceIdsInCurrentParent = useMemo(() => {
    if (!activeParentButton) return new Set<number>();
    const set = new Set<number>();
    for (const btn of buttons) {
      if ((btn.parent_button_id ?? null) === activeParentButton.id && btn.target_type === 'service') {
        const sid = Number.parseInt(btn.target_value, 10);
        if (Number.isFinite(sid) && sid > 0) set.add(sid);
      }
    }
    return set;
  }, [buttons, activeParentButton]);

  const batchFilteredServices = useMemo(() => {
    const q = batchServiceSearch.trim().toLowerCase();
    return services.filter((s) => {
      if (batchCategoryFilter !== 'all' && String(s.category_id) !== batchCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.provider_name || '').toLowerCase().includes(q) ||
        (s.category_name || '').toLowerCase().includes(q) ||
        (s.api_service_id || '').toLowerCase().includes(q)
      );
    });
  }, [services, batchCategoryFilter, batchServiceSearch]);

  const handleSaveAllToDatabase = async () => {
    setSavingAllDatabase(true);
    try {
      // Flush pending submenu prompt edit if changed
      if (activeParentButton) {
        const cleanPrompt = parentPromptDraft.trim() || DEFAULT_SUBMENU_PROMPT_TEXT;
        const currentPrompt =
          activeParentButton.reply_message?.trim() || activeParentButton.target_value?.trim() || '';
        if (cleanPrompt !== currentPrompt) {
          await api.updateBotButton(activeParentButton.id, {
            target_type: 'submenu',
            target_value: cleanPrompt,
            reply_message: cleanPrompt,
          });
        }
      }

      // Flush open inline edit card if user clicked Save All directly
      if (editingId != null && editDraft.label.trim()) {
        const valToSave =
          editDraft.target_type === 'submenu'
            ? editDraft.target_value.trim() || DEFAULT_SUBMENU_PROMPT_TEXT
            : editDraft.target_value;
        await api.updateBotButton(editingId, {
          label: editDraft.label.trim(),
          target_type: editDraft.target_type,
          target_value: valToSave,
          reply_message:
            editDraft.target_type === 'submenu'
              ? valToSave
              : editDraft.target_type === 'service' ||
                  editDraft.target_type === 'category' ||
                  editDraft.target_type === 'builtin'
                ? editDraft.reply_message.trim() || null
                : null,
          parent_button_id: editDraft.parent_button_id,
          row_width: editDraft.row_width,
          button_style: editDraft.button_style,
        });
        setEditingId(null);
      }

      const res = await api.saveDatabaseState();
      await onRefresh();
      const summaryText = `تم تأكيد حفظ ${res.counts.botButtons} زر (${res.counts.childButtons} زر فرعي و ${res.counts.linkedServiceButtons} رابط خدمة) و ${res.counts.activeServices} خدمة مفعلة بشكل دائم (تبقى محفوظة بعد إعادة تشغيل الخادم).`;
      setLastSavedSummary(summaryText);
      onNotify(summaryText, 'success', {
        title: 'تم الحفظ الدائم في قاعدة البيانات',
      });
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'تعذر حفظ التعديلات في قاعدة البيانات.',
        'error'
      );
    } finally {
      setSavingAllDatabase(false);
    }
  };

  const handleBatchLinkServicesToSubmenu = async () => {
    if (!activeParentButton || batchSelectedServiceIds.length === 0) {
      onNotify('يرجى تحديد خدمة واحدة على الأقل لربطها بالزر الفرعي.', 'warning');
      return;
    }
    setLinkingBatchServices(true);
    try {
      const res = await api.linkServicesToSubmenu(activeParentButton.id, {
        serviceIds: batchSelectedServiceIds,
        rowWidth: batchRowWidth,
        activateHiddenTargets: true,
      });
      await api.saveDatabaseState();
      await onRefresh();
      setBatchSelectedServiceIds([]);
      setShowBatchLinkPanel(false);
      setPreviewCallback(`submenu_btn_${activeParentButton.id}`);
      onNotify(
        res.addedCount > 0
          ? `تم ربط وحفظ ${res.addedCount} خدمة داخل «${activeParentButton.label}» في قاعدة البيانات بنجاح!`
          : 'الخدمات المحددة مربوطة بالفعل داخل هذا الزر.',
        res.addedCount > 0 ? 'success' : 'info',
        { title: 'ربط الخدمات بالزر الفرعي' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر ربط الخدمات المحددة.', 'error');
    } finally {
      setLinkingBatchServices(false);
    }
  };

  const supportsCustomReply =
    targetType === 'service' || targetType === 'category' || targetType === 'builtin';

  return (
    <div className="space-y-6">
      {/* Persistent Save-All Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-950/20 px-4 py-3.5">
        <div className="space-y-0.5">
          <div className="text-sm font-bold text-white">
            الحفظ الدائم للأزرار والخدمات المربوطة
          </div>
          <p className="text-xs text-slate-300">
            {lastSavedSummary ||
              `تُحفظ كل إضافة أو تعديل تلقائياً في قاعدة البيانات ونسخة المشروع الدائمة بحيث تبقى محفوظة حتى بعد إعادة تشغيل الخادم (${buttons.length} زر حالياً).`}
          </p>
        </div>
        <button
          type="button"
          disabled={savingAllDatabase}
          onClick={() => void handleSaveAllToDatabase()}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap"
        >
          <Save className="h-4 w-4" />
          {savingAllDatabase ? 'جاري الحفظ...' : 'حفظ جميع التعديلات في قاعدة البيانات'}
        </button>
      </div>

      {/* Nested Sub-Menu Level & Breadcrumb Bar */}
      <div
        className={`rounded-2xl border p-4 space-y-3 ${
          activeParentButton
            ? 'border-sky-500/40 bg-sky-950/25'
            : 'border-slate-800 bg-slate-900/90'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => openSubmenuLevel(null)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-bold transition ${
                !activeParentButton
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                  : 'bg-slate-950 text-slate-300 border border-slate-700 hover:text-white'
              }`}
            >
              <Home className="h-3.5 w-3.5" />
              القائمة الرئيسية (/start)
            </button>

            {breadcrumbPath.map((crumb, index) => {
              const isCurrent = index === breadcrumbPath.length - 1;
              return (
                <React.Fragment key={crumb.id}>
                  <ChevronLeft className="h-3.5 w-3.5 text-slate-500" />
                  <button
                    type="button"
                    onClick={() => openSubmenuLevel(crumb.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-bold transition ${
                      isCurrent
                        ? 'bg-sky-500 text-slate-950'
                        : 'bg-slate-950 text-slate-200 border border-slate-700 hover:border-sky-500/50'
                    }`}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {crumb.label}
                  </button>
                </React.Fragment>
              );
            })}
          </div>

          {activeParentButton ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowBatchLinkPanel((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                  showBatchLinkPanel
                    ? 'border-emerald-400 bg-emerald-500 text-slate-950'
                    : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                {showBatchLinkPanel ? 'إغلاق ربط الخدمات المتعدد' : 'ربط خدمات متعددة بالداخل'}
              </button>
              <button
                type="button"
                disabled={populatingPresets}
                onClick={() => void handlePopulateSmmPresets()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {populatingPresets
                  ? 'جاري إضافة الأقسام...'
                  : 'تعبئة أقسام السوشيال الشهيرة بالداخل'}
              </button>
              <button
                type="button"
                onClick={() => openSubmenuLevel(activeParentButton.parent_button_id ?? null)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-800"
              >
                <ArrowRight className="h-3.5 w-3.5" />
                رجوع للمستوى السابق
              </button>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
              <Layers className="h-3.5 w-3.5 text-sky-400" />
              لإضافة خيارات داخل أي زر، اضغط «فتح الأزرار الداخلية» بجانب الزر في القائمة بالأسفل
            </span>
          )}
        </div>

        {activeParentButton && (
          <div className="grid gap-2.5 border-t border-sky-500/20 pt-3 sm:grid-cols-12 sm:items-end">
            <div className="sm:col-span-9 space-y-1">
              <label className="block text-[11px] font-bold text-sky-300">
                الرسالة الترحيبية التي تظهر للعميل عند فتح «{activeParentButton.label}»:
              </label>
              <textarea
                rows={2}
                maxLength={1500}
                value={parentPromptDraft}
                onChange={(e) => setParentPromptDraft(e.target.value)}
                placeholder={DEFAULT_SUBMENU_PROMPT_TEXT}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-3">
              <button
                type="button"
                disabled={savingParentPrompt}
                onClick={() => void handleSaveParentPrompt()}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-3 py-2.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingParentPrompt ? 'جاري الحفظ...' : 'حفظ نص الترحيب'}
              </button>
            </div>
          </div>
        )}

        {activeParentButton && showBatchLinkPanel && (
          <div className="space-y-3 border-t border-emerald-500/25 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-emerald-300">
                  اختر الخدمات المضافة لربطها كأزرار فرعية داخل «{activeParentButton.label}» وحفظها فوراً
                </div>
                <div className="text-[11px] text-slate-400">
                  سيتم ربط وتفعيل الخدمات المختارة مباشرة على هذا الزر دون ربطها بأي قسم في بوت التلجرام.
                </div>
              </div>
              <span className="text-xs font-bold text-sky-300">
                المحدد: {batchSelectedServiceIds.length} خدمة
              </span>
            </div>

            <div className="grid gap-2 sm:grid-cols-12">
              <div className="relative sm:col-span-5">
                <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={batchServiceSearch}
                  onChange={(e) => setBatchServiceSearch(e.target.value)}
                  placeholder="ابحث عن خدمة مضافة أو مستوردة..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500"
                />
              </div>
              <select
                value={batchCategoryFilter}
                onChange={(e) => setBatchCategoryFilter(e.target.value)}
                className="sm:col-span-4 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="all">كل الخدمات ({services.length})</option>
                <option value="0">🏷️ خدمات مستقلة بدون قسم</option>
                {categories.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    🧪 اختبار: {c.name}
                  </option>
                ))}
              </select>
              <select
                value={batchRowWidth}
                onChange={(e) => setBatchRowWidth(e.target.value as BotButtonRowWidth)}
                className="sm:col-span-3 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="full">تخطيط: عرض كامل</option>
                <option value="half">تخطيط: نصف صف</option>
              </select>
            </div>

            <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-2 space-y-1">
              {batchFilteredServices.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-500">
                  لا توجد خدمات مطابقة للبحث الحالي.
                </div>
              ) : (
                batchFilteredServices.map((svc) => {
                  const alreadyLinked = alreadyLinkedServiceIdsInCurrentParent.has(svc.id);
                  const isChecked = batchSelectedServiceIds.includes(svc.id);
                  return (
                    <label
                      key={svc.id}
                      className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition ${
                        alreadyLinked
                          ? 'bg-slate-900/60 text-slate-500'
                          : isChecked
                            ? 'bg-emerald-500/15 text-emerald-100 cursor-pointer'
                            : 'hover:bg-slate-900 text-slate-200 cursor-pointer'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          disabled={alreadyLinked}
                          checked={alreadyLinked || isChecked}
                          onChange={(e) => {
                            if (alreadyLinked) return;
                            setBatchSelectedServiceIds((prev) =>
                              e.target.checked
                                ? [...prev, svc.id]
                                : prev.filter((id) => id !== svc.id)
                            );
                          }}
                          className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500"
                        />
                        <span className="truncate font-semibold">
                          🏷️ {svc.name}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-400">
                        {alreadyLinked
                          ? 'مربوط بالفعل'
                          : `$${formatUsdPrice(svc.price)}${svc.provider_name ? ` • ${svc.provider_name}` : ''}`}
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={linkingBatchServices || batchSelectedServiceIds.length === 0}
                onClick={() => void handleBatchLinkServicesToSubmenu()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {linkingBatchServices
                  ? 'جاري الربط والحفظ...'
                  : `ربط وحفظ ${batchSelectedServiceIds.length} خدمة في قاعدة البيانات`}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Top 2-column Precision Builder + Interactive Telegram Preview */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Precision Button & Reply Composer */}
        <form
          onSubmit={handleCreateButton}
          className="xl:col-span-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-base font-bold text-white">
                <Plus className="h-4 w-4 text-emerald-400" />
                {activeParentButton
                  ? `إضافة زر فرعي داخل «${activeParentButton.label}»`
                  : 'هيكلة زر جديد وتخصيص رسالة الرد'}
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                {activeParentButton
                  ? 'سيظهر هذا الزر للعميل فور الضغط على الزر الأب، ويمكن أن يكون قائمة فرعية أو خدمة أو قسم أو رابط.'
                  : 'أنشئ زراً رئيسياً (أو قائمة فرعية تحتوي على خيارات بالداخل)، وخصّص رسالة الرد التلقائي فوراً.'}
              </p>
            </div>
            {targetType === 'service' && selectedServicePreview && (
              <button
                type="button"
                onClick={() =>
                  setLabel(`🏷️ ${selectedServicePreview.name}`.slice(0, 64))
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-slate-800 whitespace-nowrap"
              >
                <Sparkles className="h-3 w-3" />
                نسخ اسم الخدمة للزر
              </button>
            )}
          </div>

          <div className="space-y-3.5">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                اسم الزر الظاهر للعميل (مع إيموجي اختياري)
              </label>
              <input
                type="text"
                required
                maxLength={64}
                placeholder={
                  activeParentButton
                    ? 'مثال: 📸 إنستقرام Instagram أو متابعين تيك توك'
                    : 'مثال: بدء طلبية رشق جديدة أو 🇸🇦 واتساب السعودية'
                }
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  نوع وجهة الزر
                </label>
                <select
                  value={targetType}
                  onChange={(e) => handleTargetTypeChange(e.target.value as BotButtonTargetType)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="submenu">📂 قائمة فرعية (يفتح خيارات وأزرار بداخله)</option>
                  <option value="service">🏷️ ربط بخدمة محددة (مباشرة بدون ربط بأي قسم)</option>
                  <option value="category">🧪 ربط بقسم اختبار (للإدارة فقط — مخفي عن المستخدمين)</option>
                  <option value="provider">🌐 ربط بمزود API مباشر</option>
                  <option value="text">📝 رسالة نصية مخصصة</option>
                  <option value="url">🔗 رابط خارجي (URL)</option>
                  <option value="builtin">⚙️ إجراء افتراضي بالبوت</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  تخطيط الزر في الصف
                </label>
                <select
                  value={rowWidth}
                  onChange={(e) => setRowWidth(e.target.value as BotButtonRowWidth)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="full">عرض كامل (زر واحد بالصف)</option>
                  <option value="half">نصف صف (زرّان متجاوران)</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  لون الزر في تليجرام
                </label>
                <select
                  value={buttonStyle}
                  onChange={(e) => setButtonStyle(e.target.value as BotButtonStyle | '')}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="">تلقائي حسب النوع (أخضر/أزرق)</option>
                  <option value="success">🟢 أخضر — خدمة / طلب / شحن</option>
                  <option value="primary">🔵 أزرق — إعدادات / دعم / متابعة</option>
                  <option value="danger">🔴 أحمر — رجوع / إلغاء / تحذير</option>
                  <option value="default">⚪ رمادي افتراضي</option>
                </select>
              </div>
            </div>

            {targetType === 'submenu' && (
              <div className="space-y-2 rounded-xl border border-sky-500/25 bg-sky-500/5 p-3.5">
                <label className="flex items-center gap-1.5 text-xs font-bold text-sky-300">
                  <FolderPlus className="h-3.5 w-3.5" />
                  الرسالة الترحيبية عند فتح هذه القائمة الفرعية (اختياري)
                </label>
                <textarea
                  rows={2}
                  maxLength={1500}
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  placeholder={DEFAULT_SUBMENU_PROMPT_TEXT}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5">
                  {REPLY_TEMPLATE_VARIABLES.slice(0, 4).map((item) => (
                    <button
                      key={item.token}
                      type="button"
                      onClick={() =>
                        setTargetValue((prev) => (prev ? `${prev} ${item.token}` : item.token))
                      }
                      className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                    >
                      <span className="font-mono text-sky-400" dir="ltr">
                        {item.token}
                      </span>{' '}
                      <span className="text-slate-400">({item.label})</span>
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-400">
                  بعد إضافة الزر ستتمكن من فتحه وإضافة كل الأقسام أو الخدمات المطلوبة بداخله بسهولة.
                </p>
              </div>
            )}

            {/* 2-Step Precision Service Picker OR Inline Create + Link */}
            {targetType === 'service' && (
              <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setServiceLinkMode('existing')}
                      className={`rounded-md px-3 py-1.5 transition ${
                        serviceLinkMode === 'existing'
                          ? 'bg-sky-500 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      اختيار خدمة مضافة ({services.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setServiceLinkMode('create_new');
                      }}
                      className={`rounded-md px-3 py-1.5 transition ${
                        serviceLinkMode === 'create_new'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      + إنشاء وربط خدمة جديدة الآن
                    </button>
                  </div>
                </div>

                {serviceLinkMode === 'existing' ? (
                  <>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <select
                        value={selectedCategoryFilter}
                        onChange={(e) => handleCategoryFilterChange(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="all">كل الخدمات ({services.length})</option>
                        <option value="0">🏷️ خدمات مستقلة بدون قسم</option>
                        {categories.map((c) => {
                          const cnt = services.filter((s) => s.category_id === c.id).length;
                          return (
                            <option key={c.id} value={String(c.id)}>
                              🧪 اختبار: {c.name} ({cnt})
                            </option>
                          );
                        })}
                      </select>

                      <div className="relative">
                        <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                        <input
                          type="text"
                          value={serviceSearch}
                          onChange={(e) => setServiceSearch(e.target.value)}
                          placeholder="ابحث بالاسم، المزود، أو الكود..."
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500"
                        />
                      </div>
                    </div>

                    <select
                      value={targetValue}
                      onChange={(e) => {
                        setTargetValue(e.target.value);
                        const picked = services.find((s) => String(s.id) === e.target.value);
                        if (picked?.reply_message && !replyMessage.trim()) {
                          setReplyMessage(picked.reply_message);
                        }
                      }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                    >
                      {filteredServices.length === 0 && (
                        <option value="">لا توجد خدمات مطابقة للبحث الحالي</option>
                      )}
                      {filteredServices.map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          🏷️ {s.name} — ${formatUsdPrice(s.price)}
                          {s.provider_name ? ` (${s.provider_name})` : ''}
                          {s.reply_message ? ' • [له رد مخصص]' : ''}
                        </option>
                      ))}
                    </select>

                    {selectedServicePreview && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/20 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                        <span>
                          الخدمة: <strong>{selectedServicePreview.name}</strong>
                          {selectedServicePreview.api_service_id ? (
                            <span className="mr-1.5 font-mono text-sky-300" dir="ltr">
                              ({selectedServicePreview.api_service_id})
                            </span>
                          ) : null}
                        </span>
                        <span className="font-mono tabular-nums text-emerald-300">
                          ${formatUsdPrice(selectedServicePreview.price)} •{' '}
                          {selectedServicePreview.provider_name || 'تنفيذ مباشر'}
                        </span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="space-y-2.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
                    <div className="text-[11px] font-bold text-emerald-300">
                      ✅ تُنشأ الخدمة مباشرة وترتبط بهذا الزر فقط — دون ربطها بأي قسم في البوت:
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                        اسم الخدمة المرتبطة بالزر (يأخذ اسم الزر إن تُرك فارغاً)
                      </label>
                      <input
                        type="text"
                        value={newSvcName}
                        onChange={(e) => setNewSvcName(e.target.value)}
                        placeholder={label.trim() || 'مثال: متابعين إنستقرام ثابت'}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                      />
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                          المزود (SMS / SMM / يدوي)
                        </label>
                        <select
                          value={newSvcProviderId}
                          onChange={(e) => setNewSvcProviderId(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                        >
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.category === 'sms' ? '📱' : '🚀'} {p.name}
                            </option>
                          ))}
                          <option value="manual">🛠️ تنفيذ مباشر / يدوي</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                          كود الخدمة بالـ API (اختياري)
                        </label>
                        <input
                          type="text"
                          dir="ltr"
                          value={newSvcApiCode}
                          onChange={(e) => setNewSvcApiCode(e.target.value)}
                          placeholder="wa:53 أو 4502"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                          السعر ($)
                        </label>
                        <input
                          type="number"
                          step="0.00001"
                          min="0"
                          dir="ltr"
                          value={newSvcPrice}
                          onChange={(e) => setNewSvcPrice(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono tabular-nums text-xs text-white"
                        />
                      </div>
                    </div>

                    {providers.find((p) => p.id === newSvcProviderId)?.category === 'smm' && (
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                            الحد الأدنى للكمية
                          </label>
                          <input
                            type="number"
                            min="1"
                            dir="ltr"
                            value={newSvcMin}
                            onChange={(e) => setNewSvcMin(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono tabular-nums text-xs text-white"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                            الحد الأقصى للكمية
                          </label>
                          <input
                            type="number"
                            min="1"
                            dir="ltr"
                            value={newSvcMax}
                            onChange={(e) => setNewSvcMax(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono tabular-nums text-xs text-white"
                          />
                        </div>
                      </div>
                    )}

                    <input
                      type="text"
                      value={newSvcDescription}
                      onChange={(e) => setNewSvcDescription(e.target.value)}
                      placeholder="وصف مختصر للخدمة يظهر للعميل (مثال: تفعيل فوري أو ضمان 30 يوم)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                    />
                  </div>
                )}
              </div>
            )}

            {targetType === 'category' && (
              <div className="space-y-2">
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  ⚠️ تنبيه: الأقسام مخفية عن مستخدمي تليجرام وتظهر في لوحة الإدارة فقط للاختبار والتجربة. لربط خدمة للعملاء اختر «ربط بخدمة محددة».
                </div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  اختر قسم الاختبار المرتبط بالزر
                </label>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  {categories.map((c) => {
                    const cnt = services.filter((s) => s.category_id === c.id && s.is_active).length;
                    return (
                      <option key={c.id} value={String(c.id)}>
                        {c.icon} {c.name} ({cnt} خدمة نشطة)
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            {targetType === 'provider' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  اختر مزود API المرتبط
                </label>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.category === 'sms' ? '📱' : '🚀'} {p.name} ({p.category.toUpperCase()})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === 'builtin' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  اختر الإجراء الافتراضي
                </label>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  {Object.entries(BUILTIN_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === 'url' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  الرابط الخارجي (يجب أن يبدأ بـ https://)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  required
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  placeholder="https://t.me/numberservicbot"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white"
                />
              </div>
            )}

            {/* Custom Reply Message Editor (for service, category, or text targets) */}
            {(supportsCustomReply || targetType === 'text') && (
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                    <MessageSquareText className="h-3.5 w-3.5" />
                    {targetType === 'text'
                      ? 'نص الرسالة التي يرد بها البوت عند الضغط (مطلوب)'
                      : 'رسالة الرد المخصصة عند الضغط على الزر (اختياري)'}
                  </label>
                  <span className="text-[11px] text-slate-500">يدعم المتغيرات الديناميكية</span>
                </div>

                <textarea
                  rows={3}
                  required={targetType === 'text'}
                  maxLength={1500}
                  value={targetType === 'text' ? targetValue : replyMessage}
                  onChange={(e) =>
                    targetType === 'text'
                      ? setTargetValue(e.target.value)
                      : setReplyMessage(e.target.value)
                  }
                  placeholder={
                    targetType === 'service'
                      ? 'مثال: أهلاً {user_name}! خدمة {service_name} متاحة الآن بسعر ${price} عبر {provider} مع استبدال فوري مجاني.'
                      : targetType === 'category'
                        ? 'مثال: مرحباً {user_name}! تصفح أحدث خدمات {category_name} بأسعار مخفضة وتنفيذ تلقائي.'
                        : targetType === 'builtin'
                          ? 'مثال: أهلاً {user_name}! رصيدك الحالي ${balance}. اختر القسم أو الإجراء المطلوب:'
                          : 'اكتب الرسالة التوضيحية أو العروض التي ستظهر للعميل...'
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                />

                <div className="flex flex-wrap gap-1.5">
                  {REPLY_TEMPLATE_VARIABLES.map((item) => (
                    <button
                      key={item.token}
                      type="button"
                      onClick={() => appendVariableToCreateReply(item.token)}
                      className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                    >
                      <span className="font-mono text-sky-400" dir="ltr">
                        {item.token}
                      </span>{' '}
                      <span className="text-slate-400">({item.label})</span>
                    </button>
                  ))}
                </div>

                {targetType === 'service' && (
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={syncReplyToService}
                      onChange={(e) => setSyncReplyToService(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500"
                    />
                    حفظ نفس رسالة الرد على الخدمة نفسها أيضاً
                  </label>
                )}

                {liveRenderedDraftReply && (
                  <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-2.5 space-y-1">
                    <div className="text-[11px] font-bold text-emerald-300">
                      معاينة فورية لرسالة الرد بعد تعويض المتغيرات:
                    </div>
                    <p className="whitespace-pre-line text-xs text-slate-200 leading-relaxed">
                      {liveRenderedDraftReply}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {submitting ? 'جاري حفظ الزر ورسالة الرد...' : 'إضافة الزر وربطه فوراً بالبوت'}
          </button>
        </form>

        {/* Interactive Clickable Telegram Bot Preview */}
        <div className="xl:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                <SlidersHorizontal className="h-4 w-4 text-sky-400" />
                معاينة تفاعلية حية للبوت (اضغط لاختبار الرد)
              </h3>
              {previewCallback !== 'main_menu' ? (
                <button
                  type="button"
                  onClick={() => setPreviewCallback('main_menu')}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-slate-700"
                >
                  <Home className="h-3 w-3" />
                  القائمة الرئيسية
                </button>
              ) : (
                <span className="text-[11px] font-semibold text-emerald-400">
                  اضغط أي زر للتجربة
                </span>
              )}
            </div>

            <div
              key={simulatedScreen.screenId}
              className="rounded-2xl border border-slate-800 bg-slate-950 p-3.5 space-y-2.5 telegram-dialog-transition"
            >
              {/* Simulated Telegram Bot Message Bubble */}
              <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-3.5 py-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                  <span className="text-xs font-bold text-sky-300 truncate">
                    {simulatedScreen.title}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500" dir="ltr">
                    {simulatedScreen.callbackData}
                  </span>
                </div>
                <div className="space-y-1 text-xs text-slate-200 leading-relaxed">
                  {simulatedScreen.messageLines.map((line, i) => (
                    <p key={i} className="whitespace-pre-line">
                      {line}
                    </p>
                  ))}
                </div>
                {simulatedScreen.warnings.length > 0 && (
                  <div className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
                    {simulatedScreen.warnings.join(' • ')}
                  </div>
                )}
              </div>

              {/* Interactive Inline Keyboard */}
              {simulatedScreen.keyboard.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 py-6 text-center text-xs text-slate-500">
                  لا توجد أزرار ظاهرة في هذه الشاشة
                </div>
              ) : (
                <div className="space-y-1.5">
                  {simulatedScreen.keyboard.map((row, idx) => (
                    <div
                      key={idx}
                      className={`grid gap-1.5 ${row.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
                    >
                      {row.map((btn, bIdx) => (
                        <button
                          key={`${idx}-${bIdx}`}
                          type="button"
                          onClick={() => {
                            if (btn.callback_data) {
                              setPreviewCallback(btn.callback_data);
                            } else if (btn.url) {
                              onNotify(`رابط خارجي: ${btn.url}`, 'info');
                            }
                          }}
                          className={`telegram-inline-btn flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-center text-xs font-bold ${getTelegramButtonColorClasses(
                            btn.style
                          )}`}
                        >
                          <span className="truncate">{btn.text}</span>
                          {btn.url && <Link2 className="h-3 w-3 shrink-0 opacity-90" />}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            جرّب الضغط على أي زر في المعاينة أعلاه للتحقق من القسم المرتبط، الخدمة، ورسالة الرد المخصصة قبل استخدامها فعلياً داخل تليجرام.
          </p>
        </div>
      </div>

      {/* Existing Buttons Full Manual Control List */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white">
              {activeParentButton
                ? `الأزرار الداخلية لقائمة «${activeParentButton.label}» (${filteredButtonsList.length})`
                : `أزرار القائمة الرئيسية للبوت (${filteredButtonsList.length} / ${currentLevelButtons.length})`}
            </h3>
            <p className="text-xs text-slate-400">
              عدّل التسمية، افتح الأزرار الداخلية لإضافة خيارات متفرعة، خصّص رسالة الرد، أو نظّف الأزرار المكررة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAllLevelsInList((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold whitespace-nowrap ${
                showAllLevelsInList
                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              {showAllLevelsInList ? 'عرض المستوى الحالي فقط' : `عرض كل المستويات (${buttons.length})`}
            </button>
            <button
              type="button"
              disabled={cleaningUp}
              onClick={handleCleanupButtons}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold whitespace-nowrap ${
                issueCount > 0
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {cleaningUp
                ? 'جاري التنظيف...'
                : issueCount > 0
                  ? `تنظيف المكرر والمعطوب (${issueCount})`
                  : 'تنظيف المكرر والمعطوب'}
            </button>
            {buttons.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={bulkTogglingAll}
                  onClick={() =>
                    setBulkToggleTarget(buttons.some((b) => b.is_active) ? false : true)
                  }
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold whitespace-nowrap disabled:opacity-50 ${
                    buttons.some((b) => b.is_active)
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                  }`}
                >
                  {buttons.some((b) => b.is_active) ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" />
                      تعطيل جميع الأزرار
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" />
                      تفعيل جميع الأزرار
                    </>
                  )}
                </button>
                {!confirmClearAll && (
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20 whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    إلغاء جميع الأزرار (البدء من الصفر)
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setConfirmClearAll(false);
                setConfirmResetDefaults(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              استعادة الافتراضي
            </button>
          </div>
        </div>

        {confirmResetDefaults && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-950/35 px-4 py-3 text-xs">
            <div className="space-y-0.5 text-amber-100">
              <div className="font-bold">
                تأكيد استعادة الأزرار الافتراضية ({buttons.filter((b) => !b.is_system).length} زر مخصص حالياً)؟
              </div>
              <div className="text-[11px] text-amber-200/80">
                سيؤدي هذا الإجراء إلى استبدال القائمة الحالية بالأزرار الافتراضية للنظام وإزالة الأزرار المخصصة التي أضفتها.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={resettingDefaults}
                onClick={async () => {
                  setResettingDefaults(true);
                  try {
                    await api.resetDefaultBotButtons();
                    setConfirmResetDefaults(false);
                    setActiveParentId(null);
                    setEditingId(null);
                    await onRefresh();
                    openSubmenuLevel(null);
                    onNotify('تمت استعادة الأزرار الافتراضية للبوت بنجاح.', 'info');
                  } finally {
                    setResettingDefaults(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {resettingDefaults ? 'جاري الاستعادة...' : 'نعم، استعادة الافتراضي'}
              </button>
              <button
                type="button"
                disabled={resettingDefaults}
                onClick={() => setConfirmResetDefaults(false)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                تراجع
              </button>
            </div>
          </div>
        )}

        {confirmClearAll && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/35 px-4 py-3 text-xs">
            <div className="space-y-0.5 text-rose-200">
              <div className="font-bold">هل أنت متأكد من إلغاء وحذف جميع أزرار البوت الحالية ({buttons.length} زر)؟</div>
              <div className="text-[11px] text-rose-300/80">
                سيتم مسح القائمة الرئيسية وجميع الأزرار الفرعية لتبدأ ببناء البوت زراً تلو الآخر من الصفر.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={clearingAll}
                onClick={() => void handleClearAllButtons()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-rose-400 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {clearingAll ? 'جاري المسح...' : 'نعم، احذف جميع الأزرار'}
              </button>
              <button
                type="button"
                disabled={clearingAll}
                onClick={() => setConfirmClearAll(false)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                تراجع
              </button>
            </div>
          </div>
        )}

        {/* Search & Type Filter Toolbar */}
        <div className="grid gap-2.5 sm:grid-cols-12">
          <div className="relative sm:col-span-7">
            <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="ابحث باسم الزر أو رسالة الرد المخصصة..."
              className="w-full rounded-xl border border-slate-800 bg-slate-950 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500"
            />
          </div>
          <select
            value={listTypeFilter}
            onChange={(e) => setListTypeFilter(e.target.value as 'all' | BotButtonTargetType)}
            className="sm:col-span-5 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
          >
            <option value="all">جميع أنواع الأزرار</option>
            <option value="submenu">القوائم الفرعية ({buttons.filter((b) => b.target_type === 'submenu').length})</option>
            <option value="service">أزرار الخدمات ({buttons.filter((b) => b.target_type === 'service').length})</option>
            <option value="category">أزرار الأقسام ({buttons.filter((b) => b.target_type === 'category').length})</option>
            <option value="provider">أزرار مزودي API ({buttons.filter((b) => b.target_type === 'provider').length})</option>
            <option value="text">الرسائل النصية ({buttons.filter((b) => b.target_type === 'text').length})</option>
            <option value="url">الروابط الخارجية ({buttons.filter((b) => b.target_type === 'url').length})</option>
            <option value="builtin">الإجراءات الافتراضية ({buttons.filter((b) => b.target_type === 'builtin').length})</option>
          </select>
        </div>

        <div className="space-y-2.5">
          {filteredButtonsList.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 py-8 px-4 text-center space-y-3">
              {activeParentButton ? (
                <p className="text-xs text-slate-400">
                  لا توجد أزرار داخل «{activeParentButton.label}» بعد — أضف زراً فرعياً أو خدمة من النموذج بالأعلى، أو اضغط «تعبئة أقسام السوشيال الشهيرة بالداخل».
                </p>
              ) : buttons.length === 0 ? (
                <div className="mx-auto max-w-2xl space-y-3">
                  <div className="text-sm font-bold text-emerald-300">
                    تم إلغاء جميع أزرار التلجرام السابقة — البوت الآن جاهز للبناء زراً تلو الآخر من الصفر
                  </div>
                  <div className="grid gap-2.5 text-right sm:grid-cols-3 text-xs">
                    <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3 space-y-1">
                      <div className="font-bold text-sky-300">1. أنشئ الزر الرئيسي</div>
                      <p className="text-[11px] text-slate-400">
                        اكتب اسم الزر واختر «قائمة فرعية» (مثل: بدء طلبية رشق جديدة أو أرقام واتساب) ثم اضغط إضافة.
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3 space-y-1">
                      <div className="font-bold text-amber-300">2. افتح الأزرار الداخلية</div>
                      <p className="text-[11px] text-slate-400">
                        اضغط «إضافة خيارات بالداخل» بجانب الزر لتبني الأزرار الفرعية بداخله (متابعين، مشاهدات، دول...).
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3 space-y-1">
                      <div className="font-bold text-emerald-300">3. اربط كل زر فرعي بخدمته</div>
                      <p className="text-[11px] text-slate-400">
                        اختر «ربط بخدمة محددة» لربط أي خدمة جاهزة أو إنشاء خدمة جديدة ومزودها مباشرة من نفس المكان.
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  لا توجد أزرار مطابقة لخيارات البحث الحالية.
                </p>
              )}
            </div>
          )}

          {filteredButtonsList.map((btn) => {
            const siblings = buttons.filter(
              (s) => (s.parent_button_id ?? null) === (btn.parent_button_id ?? null)
            );
            const siblingIndex = siblings.findIndex((s) => s.id === btn.id);
            const isEditing = editingId === btn.id;
            const isBusy = busyId === btn.id;
            const childCount = childrenCountMap.get(btn.id) ?? 0;
            const parentObj = btn.parent_button_id != null ? buttonMap.get(btn.parent_button_id) : undefined;
            const canNestChildren = !btn.is_system && btn.target_type !== 'url' && btn.target_type !== 'builtin';
            const linkedSvc =
              btn.target_type === 'service'
                ? services.find((s) => String(s.id) === btn.target_value)
                : undefined;
            const effectiveReply = btn.reply_message?.trim() || linkedSvc?.reply_message?.trim() || '';

            const effectiveStyle =
              btn.button_style ?? inferPreviewButtonStyle(btn) ?? 'default';

            return (
              <div
                key={btn.id}
                className={`rounded-xl border px-4 py-3 space-y-3 ${
                  btn.is_active
                    ? btn.target_type === 'submenu'
                      ? 'border-sky-500/30 bg-slate-950'
                      : 'border-slate-800 bg-slate-950'
                    : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                }`}
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
                      <span
                        className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
                          effectiveStyle === 'success'
                            ? 'bg-[#48a84b]'
                            : effectiveStyle === 'primary'
                              ? 'bg-[#3390ec]'
                              : effectiveStyle === 'danger'
                                ? 'bg-[#d1584f]'
                                : 'bg-slate-500'
                        }`}
                        title={`لون الزر: ${effectiveStyle}`}
                      />
                      <span>{btn.label}</span>
                      <span
                        className={`text-[11px] font-bold ${
                          btn.is_active ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        • {btn.is_active ? 'ظاهر' : 'مخفي'}
                      </span>
                      <span className="text-[11px] font-medium text-slate-400">
                        ({btn.row_width === 'full' ? 'عرض كامل' : 'نصف صف'})
                      </span>
                      {(btn.target_type === 'submenu' || childCount > 0) && (
                        <span className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                          <FolderOpen className="h-3 w-3" />
                          {childCount} خيار بالداخل
                        </span>
                      )}
                      {parentObj && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                          داخل: {parentObj.label}
                        </span>
                      )}
                      {btn.is_system && (
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                          زر افتراضي
                        </span>
                      )}
                      {effectiveReply && btn.target_type !== 'submenu' && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                          <MessageSquareText className="h-3 w-3" />
                          رد مخصص
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-400">
                      <span className="text-slate-500">{TARGET_TYPE_LABELS[btn.target_type]}:</span>{' '}
                      <span className="text-slate-200">{describeTarget(btn)}</span>
                    </div>
                    {effectiveReply && btn.target_type !== 'submenu' && (
                      <div className="truncate text-[11px] text-amber-200/80">
                        الرد: {effectiveReply}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {canNestChildren && (
                      <button
                        type="button"
                        onClick={() => openSubmenuLevel(btn.id)}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold whitespace-nowrap ${
                          btn.target_type === 'submenu' || childCount > 0
                            ? 'border border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                            : 'border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                        }`}
                      >
                        {btn.target_type === 'submenu' || childCount > 0 ? (
                          <FolderOpen className="h-3.5 w-3.5" />
                        ) : (
                          <FolderPlus className="h-3.5 w-3.5" />
                        )}
                        {childCount > 0
                          ? `فتح الأزرار الداخلية (${childCount})`
                          : 'إضافة خيارات بالداخل'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={siblingIndex <= 0 || isBusy}
                      title="تحريك لأعلى"
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.moveBotButton(btn.id, 'up');
                          await onRefresh();
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={siblingIndex === siblings.length - 1 || isBusy}
                      title="تحريك لأسفل"
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.moveBotButton(btn.id, 'down');
                          await onRefresh();
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.updateBotButton(btn.id, {
                            row_width: btn.row_width === 'full' ? 'half' : 'full',
                          });
                          await onRefresh();
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 whitespace-nowrap"
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      {btn.row_width === 'full' ? 'نصف صف' : 'عرض كامل'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (isEditing) {
                          setEditingId(null);
                        } else {
                          setEditingId(btn.id);
                          const currentSvc =
                            btn.target_type === 'service'
                              ? services.find((s) => String(s.id) === btn.target_value)
                              : undefined;
                          setEditCategoryFilter(
                            currentSvc ? String(currentSvc.category_id) : 'all'
                          );
                          setEditDraft({
                            label: btn.label,
                            target_type: btn.target_type,
                            target_value: btn.target_value,
                            reply_message: btn.reply_message || currentSvc?.reply_message || '',
                            parent_button_id: btn.parent_button_id ?? null,
                            row_width: btn.row_width,
                            button_style:
                              btn.button_style ?? inferPreviewButtonStyle(btn) ?? 'default',
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-sky-300 hover:bg-slate-700 whitespace-nowrap"
                    >
                      <Pencil className="h-3.5 w-3.5" /> تعديل والرد
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.toggleBotButtonVisibility(btn.id);
                          await onRefresh();
                          onNotify(btn.is_active ? 'تم إخفاء الزر.' : 'تم إظهار الزر.');
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold whitespace-nowrap ${
                        btn.is_active
                          ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                          : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      }`}
                    >
                      {btn.is_active ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      {btn.is_active ? 'إخفاء' : 'إظهار'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      title="حذف الزر"
                      onClick={() => setConfirmButton(btn)}
                      className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Precision Inline Edit Panel */}
                {isEditing && (
                  <div className="space-y-3 border-t border-slate-800 pt-3">
                    <div className="grid gap-2.5 sm:grid-cols-5">
                      <input
                        type="text"
                        maxLength={64}
                        value={editDraft.label}
                        onChange={(e) => setEditDraft((p) => ({ ...p, label: e.target.value }))}
                        placeholder="اسم الزر"
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      />
                      <select
                        value={editDraft.target_type}
                        onChange={(e) => {
                          const nt = e.target.value as BotButtonTargetType;
                          let nv = '';
                          if (nt === 'submenu') nv = editDraft.reply_message || DEFAULT_SUBMENU_PROMPT_TEXT;
                          else if (nt === 'service') nv = String(services[0]?.id ?? '');
                          else if (nt === 'category') nv = String(categories[0]?.id ?? '');
                          else if (nt === 'provider') nv = providers[0]?.id ?? 'herosms';
                          else if (nt === 'builtin') nv = 'herosms_apps_p_0';
                          setEditDraft((p) => ({ ...p, target_type: nt, target_value: nv }));
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="submenu">قائمة فرعية (أزرار بالداخل)</option>
                        <option value="service">ربط بخدمة محددة (مباشرة بدون قسم)</option>
                        <option value="category">ربط بقسم اختبار (للإدارة فقط)</option>
                        <option value="provider">ربط بمزود API</option>
                        <option value="text">رسالة نصية مخصصة</option>
                        <option value="url">رابط خارجي (URL)</option>
                        <option value="builtin">إجراء افتراضي بالبوت</option>
                      </select>
                      <select
                        value={editDraft.parent_button_id ?? ''}
                        onChange={(e) =>
                          setEditDraft((p) => ({
                            ...p,
                            parent_button_id: e.target.value ? Number.parseInt(e.target.value, 10) : null,
                          }))
                        }
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="">القائمة الرئيسية (/start)</option>
                        {buttons
                          .filter(
                            (candidate) =>
                              candidate.id !== btn.id &&
                              !candidate.is_system &&
                              candidate.target_type !== 'url' &&
                              candidate.target_type !== 'builtin'
                          )
                          .map((candidate) => (
                            <option key={candidate.id} value={String(candidate.id)}>
                              داخل: {candidate.label}
                            </option>
                          ))}
                      </select>
                      <select
                        value={editDraft.row_width}
                        onChange={(e) =>
                          setEditDraft((p) => ({ ...p, row_width: e.target.value as BotButtonRowWidth }))
                        }
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="full">عرض كامل</option>
                        <option value="half">نصف صف</option>
                      </select>
                      <select
                        value={editDraft.button_style}
                        onChange={(e) =>
                          setEditDraft((p) => ({
                            ...p,
                            button_style: e.target.value as BotButtonStyle,
                          }))
                        }
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="success">🟢 أخضر (خدمة/طلب)</option>
                        <option value="primary">🔵 أزرق (إعدادات/دعم)</option>
                        <option value="danger">🔴 أحمر (رجوع/إلغاء)</option>
                        <option value="default">⚪ رمادي افتراضي</option>
                      </select>
                    </div>

                    {editDraft.target_type === 'service' && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <select
                          value={editCategoryFilter}
                          onChange={(e) => {
                            const cid = e.target.value;
                            setEditCategoryFilter(cid);
                            const matching =
                              cid === 'all'
                                ? services
                                : services.filter((s) => String(s.category_id) === cid);
                            if (
                              matching.length > 0 &&
                              !matching.some((s) => String(s.id) === editDraft.target_value)
                            ) {
                              setEditDraft((p) => ({
                                ...p,
                                target_value: String(matching[0].id),
                              }));
                            }
                          }}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                        >
                          <option value="all">كل الخدمات</option>
                          <option value="0">🏷️ خدمات مستقلة بدون قسم</option>
                          {categories.map((c) => (
                            <option key={c.id} value={String(c.id)}>
                              🧪 {c.name}
                            </option>
                          ))}
                        </select>
                        <select
                          value={editDraft.target_value}
                          onChange={(e) =>
                            setEditDraft((p) => ({ ...p, target_value: e.target.value }))
                          }
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                        >
                          {editFilteredServices.map((s) => (
                            <option key={s.id} value={String(s.id)}>
                              🏷️ {s.name} — ${formatUsdPrice(s.price)}
                              {s.provider_name ? ` (${s.provider_name})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {editDraft.target_type === 'category' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) =>
                          setEditDraft((p) => ({ ...p, target_value: e.target.value }))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.icon} {c.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'provider' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) =>
                          setEditDraft((p) => ({ ...p, target_value: e.target.value }))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.category.toUpperCase()})
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'builtin' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) =>
                          setEditDraft((p) => ({ ...p, target_value: e.target.value }))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {Object.entries(BUILTIN_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'submenu' && (
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-semibold text-sky-300">
                          رسالة الترحيب عند فتح هذه القائمة الفرعية:
                        </label>
                        <textarea
                          rows={2}
                          value={editDraft.target_value}
                          onChange={(e) =>
                            setEditDraft((p) => ({
                              ...p,
                              target_value: e.target.value,
                              reply_message: e.target.value,
                            }))
                          }
                          placeholder={DEFAULT_SUBMENU_PROMPT_TEXT}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white"
                        />
                        <div className="flex flex-wrap gap-1">
                          {REPLY_TEMPLATE_VARIABLES.slice(0, 4).map((v) => (
                            <button
                              key={v.token}
                              type="button"
                              onClick={() =>
                                setEditDraft((p) => {
                                  const nextVal = p.target_value ? `${p.target_value} ${v.token}` : v.token;
                                  return {
                                    ...p,
                                    target_value: nextVal,
                                    reply_message: nextVal,
                                  };
                                })
                              }
                              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500"
                            >
                              <span className="font-mono text-sky-300" dir="ltr">
                                {v.token}
                              </span>{' '}
                              <span className="text-slate-400">({v.label})</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {editDraft.target_type === 'text' && (
                      <div className="space-y-1.5">
                        <textarea
                          rows={2}
                          value={editDraft.target_value}
                          onChange={(e) =>
                            setEditDraft((p) => ({ ...p, target_value: e.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white"
                        />
                        <div className="flex flex-wrap gap-1">
                          {REPLY_TEMPLATE_VARIABLES.slice(0, 5).map((v) => (
                            <button
                              key={v.token}
                              type="button"
                              onClick={() =>
                                setEditDraft((p) => ({
                                  ...p,
                                  target_value: p.target_value ? `${p.target_value} ${v.token}` : v.token,
                                }))
                              }
                              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500"
                            >
                              <span className="font-mono text-sky-300" dir="ltr">
                                {v.token}
                              </span>{' '}
                              <span className="text-slate-400">({v.label})</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {editDraft.target_type === 'url' && (
                      <input
                        type="url"
                        dir="ltr"
                        value={editDraft.target_value}
                        onChange={(e) =>
                          setEditDraft((p) => ({ ...p, target_value: e.target.value }))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
                      />
                    )}

                    {(editDraft.target_type === 'service' ||
                      editDraft.target_type === 'category' ||
                      editDraft.target_type === 'builtin') && (
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-semibold text-amber-300">
                          رسالة الرد المخصصة عند الضغط (اتركها فارغة لاستخدام الرد الافتراضي):
                        </label>
                        <textarea
                          rows={2}
                          maxLength={1500}
                          value={editDraft.reply_message}
                          onChange={(e) =>
                            setEditDraft((p) => ({ ...p, reply_message: e.target.value }))
                          }
                          placeholder="مثال: أهلاً {user_name}! الخدمة {service_name} بسعر ${price}..."
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white placeholder:text-slate-500"
                        />
                        <div className="flex flex-wrap gap-1">
                          {REPLY_TEMPLATE_VARIABLES.map((v) => (
                            <button
                              key={v.token}
                              type="button"
                              onClick={() =>
                                setEditDraft((p) => ({
                                  ...p,
                                  reply_message: p.reply_message
                                    ? `${p.reply_message} ${v.token}`
                                    : v.token,
                                }))
                              }
                              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500"
                            >
                              <span className="font-mono text-sky-300" dir="ltr">
                                {v.token}
                              </span>{' '}
                              <span className="text-slate-400">({v.label})</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const valToSave =
                              editDraft.target_type === 'submenu'
                                ? editDraft.target_value.trim() || DEFAULT_SUBMENU_PROMPT_TEXT
                                : editDraft.target_value;
                            await api.updateBotButton(btn.id, {
                              label: editDraft.label,
                              target_type: editDraft.target_type,
                              target_value: valToSave,
                              reply_message:
                                editDraft.target_type === 'submenu'
                                  ? valToSave
                                  : editDraft.target_type === 'service' ||
                                      editDraft.target_type === 'category' ||
                                      editDraft.target_type === 'builtin'
                                    ? editDraft.reply_message.trim() || null
                                    : null,
                              parent_button_id: editDraft.parent_button_id,
                              row_width: editDraft.row_width,
                              button_style: editDraft.button_style,
                            });
                            setEditingId(null);
                            await onRefresh();
                            onNotify('تم حفظ تعديلات الزر ورسالة الرد بنجاح.', 'success');
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'تعذر تحديث الزر.',
                              'error'
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                      >
                        <Save className="h-3.5 w-3.5" /> حفظ التعديلات
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <ConfirmModal
        isOpen={Boolean(confirmButton)}
        title="تأكيد حذف الزر"
        message={`هل أنت متأكد من رغبتك في حذف الزر "${confirmButton?.label ?? ''}"؟`}
        onConfirm={async () => {
          if (!confirmButton) return;
          const btnId = confirmButton.id;
          setConfirmButton(null);
          setBusyId(btnId);
          try {
            await api.deleteBotButton(btnId);
            if (activeParentId === btnId) setActiveParentId(null);
            await onRefresh();
            onNotify('تم حذف الزر من قائمة البوت.');
          } finally {
            setBusyId(null);
          }
        }}
        onCancel={() => setConfirmButton(null)}
      />

      <ConfirmModal
        isOpen={bulkToggleTarget !== null}
        title={bulkToggleTarget ? 'تأكيد تفعيل جميع الأزرار' : 'تأكيد تعطيل جميع الأزرار دفعة واحدة'}
        message={
          bulkToggleTarget
            ? `سيتم تفعيل وإظهار جميع أزرار البوت (${buttons.length} زر) للعملاء. هل أنت متأكد؟`
            : `تحذير: سيؤدي هذا الإجراء إلى تعطيل وإخفاء جميع أزرار البوت الحالية (${buttons.length} زر) عن المستخدمين دفعة واحدة. هل أنت متأكد من المتابعة؟`
        }
        confirmText={bulkToggleTarget ? 'نعم، تفعيل الكل' : 'نعم، تعطيل الكل'}
        cancelText="إلغاء"
        isDangerous={bulkToggleTarget === false}
        onConfirm={handleBulkToggleAllButtons}
        onCancel={() => setBulkToggleTarget(null)}
      />
    </div>
  );
};
