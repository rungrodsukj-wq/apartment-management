// src/app/waitlists/page.tsx
'use client';

import { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '../../context/AuthContext';
import { canEditPage, canDeletePage } from '../../lib/permissions';
import { logAudit, describeChanges } from '../../lib/audit';

interface Waitlist {
    id: string;
    name: string;
    room_type: string;
    kitchen_type: string;
    building?: string | null;
    floor?: number | null;
    view_preference: string;
    start_date: string;
    end_date: string;
    special_request: string;
    allocation_note?: string;
    bed_size: string; 
    preferred_floors: number[]; 
    monthly_rent?: number; 
    status?: string;
    contract_id?: string | null;
    queue_number?: number;
}

export default function BookingsPage() {
    const { profile } = useAuth();
    const isEditable = canEditPage(profile, 'waitlists');
    const canDelete = canDeletePage(profile, 'waitlists');

    const router = useRouter();
    const [items, setItems] = useState<Waitlist[]>([]);
    const [loading, setLoading] = useState(true);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [filterBuilding, setFilterBuilding] = useState('');
    const [filterFloor, setFilterFloor] = useState('');
    const [filterRoomType, setFilterRoomType] = useState('');
    const [filterKitchen, setFilterKitchen] = useState('');
    const [filterView, setFilterView] = useState('');
    const [searchQuery, setSearchQuery] = useState('');
    const [startDate, setStartDate] = useState<string | null>(null);
    // runtime detection: some deployments schemas may omit `contract_id` on `waitlists`
    const [waitlistsHasContractId, setWaitlistsHasContractId] = useState<boolean | null>(null);

    const [formData, setFormData] = useState({
        name: '',
        room_type: 'One Bedroom',
        kitchen_type: 'ครัวหลัง',
        view_preference: 'ทิศตะวันออก',
        bed_size: '3.5 ฟุต', 
        preferred_floors: [] as number[], 
        start_date: '',
        end_date: '',
        special_request: '',
        monthly_rent: '' as string | number
    });

    const searchParams = useSearchParams();

    useEffect(() => {
        fetchWaitlist();
    }, []);

    useEffect(() => {
        if (isEditable && searchParams.get('quickAction') === 'newWaitlist') {
            const tenantName = searchParams.get('tenantName');
            const contractId = searchParams.get('contractId');
            
            const initializeForm = async () => {
                let newData = { 
                    name: '', 
                    room_type: 'One Bedroom',
                    kitchen_type: 'ครัวหลัง', 
                    view_preference: 'ทิศตะวันออก',
                    bed_size: '3.5 ฟุต', 
                    preferred_floors: [],
                    start_date: '', 
                    end_date: '', 
                    special_request: '',
                    monthly_rent: ''
                };
                
                if (tenantName) {
                    newData.name = decodeURIComponent(tenantName);
                }
                
                if (contractId) {
                    const { data: contractData } = await supabase
                        .from('contracts')
                        .select('*')
                        .eq('id', contractId)
                        .single();
                    
                    if (contractData?.contract_end_date) {
                        const endDate = new Date(contractData.contract_end_date);
                        const startDate = new Date(endDate);
                        startDate.setDate(startDate.getDate() + 1);
                        const startDateStr = startDate.toISOString().split('T')[0];
                        
                        const calcEndDate = new Date(startDate);
                        calcEndDate.setFullYear(startDate.getFullYear() + 1);
                        calcEndDate.setDate(calcEndDate.getDate() - 1);
                        const endDateStr = calcEndDate.toISOString().split('T')[0];
                        
                        newData.start_date = startDateStr;
                        newData.end_date = endDateStr;
                    }
                }
                
                setEditingId(null);
                setFormData(newData);
                setIsModalOpen(true);
            };
            
            initializeForm();
        }
    }, [searchParams, isEditable]);

    // Detect whether the `waitlists` table has a `contract_id` column.
    useEffect(() => {
        let mounted = true;
        const check = async () => {
            try {
                const { error } = await supabase.from('waitlists').select('contract_id').limit(1);
                if (!mounted) return;
                if (error) {
                    const msg = String(error.message || '').toLowerCase();
                    if (msg.includes('does not exist') || msg.includes('could not find') || msg.includes('schema cache') || msg.includes('column')) {
                        setWaitlistsHasContractId(false);
                    } else {
                        // unexpected error — assume column exists to avoid hiding other problems
                        console.warn('Unexpected error checking waitlists.contract_id:', error);
                        setWaitlistsHasContractId(true);
                    }
                } else {
                    setWaitlistsHasContractId(true);
                }
            } catch (e) {
                console.warn('Failed to check waitlists.contract_id presence', e);
                if (mounted) setWaitlistsHasContractId(false);
            }
        };
        check();
        return () => { mounted = false; };
    }, []);

    const calculateEndDate = (startDate: string) => {
        if (!startDate) return '';
        const start = new Date(startDate);
        const end = new Date(start);
        end.setFullYear(start.getFullYear() + 1);
        end.setDate(end.getDate() - 1);
        return end.toISOString().split('T')[0];
    };

    const handleStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const selectedDate = e.target.value;
        if (!selectedDate) return;

        const [year, month] = selectedDate.split('-');
        const forcedStart = `${year}-${month}-01`;

        const newEnd = calculateEndDate(forcedStart);
        setFormData({ ...formData, start_date: forcedStart, end_date: newEnd });
    };

    const handleRoomTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
        const newType = e.target.value;
        let newKitchenType = formData.kitchen_type;
        
        if (['One Bedroom', 'Triple Bedroom', 'One Bedroom Suite'].includes(newType)) {
            newKitchenType = 'ครัวหลัง';
        }

        let newView = formData.view_preference;
        if (newType === 'One Bedroom') {
            newView = 'ทิศตะวันออก';
        } else if (newType === 'Triple Bedroom') {
            newView = newView || 'ทิศตะวันตก';
        } else {
            newView = newView || 'ทิศตะวันออก';
        }

        setFormData({
            ...formData,
            room_type: newType,
            kitchen_type: newKitchenType,
            view_preference: newView
        });
    };

    const handleFloorToggle = (floor: number) => {
        setFormData(prev => {
            const currentFloors = prev.preferred_floors || [];
            const newFloors = currentFloors.includes(floor)
                ? currentFloors.filter(f => f !== floor)
                : [...currentFloors, floor].sort((a, b) => a - b);

            return { ...prev, preferred_floors: newFloors };
        });
    };

    const allFloors = [2, 3, 4, 5, 6, 7];
    const isAllSelected = formData.preferred_floors.length === allFloors.length;

    const handleSelectAllFloors = () => {
        setFormData(prev => ({
            ...prev,
            preferred_floors: isAllSelected ? [] : [...allFloors]
        }));
    };

    async function fetchWaitlist() {
        setLoading(true);
        const { data } = await supabase
            .from('waitlists')
            .select('*')
            .order('created_at', { ascending: true });

        if (data) {
            const dataWithQueue = data.map((item: any, index: number) => ({
                ...item,
                queue_number: index + 1
            }));

            const activeItems = dataWithQueue.filter((item: any) => item.status !== 'จัดสรรห้องแล้ว');
            setItems(activeItems);
        }
        setLoading(false);
    }

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingId(null);
        setFormData({
            name: '', room_type: 'One Bedroom',
            kitchen_type: 'ครัวหลัง', view_preference: 'ทิศตะวันออก',
            bed_size: '3.5 ฟุต', preferred_floors: [],
            start_date: '', end_date: '', special_request: '',
            monthly_rent: ''
        });
    };

    const handleAddNew = () => {
        setEditingId(null);
        setFormData({
            name: '', 
            room_type: 'One Bedroom',
            kitchen_type: 'ครัวหลัง', 
            view_preference: 'ทิศตะวันออก',
            bed_size: '3.5 ฟุต', 
            preferred_floors: [],
            start_date: '', 
            end_date: '', 
            special_request: '',
            monthly_rent: ''
        });
        setIsModalOpen(true);
    };

    const handleEdit = (item: Waitlist) => {
        setEditingId(item.id);
        setFormData({
            name: item.name,
            room_type: item.room_type,
            kitchen_type: item.kitchen_type,
            view_preference: item.view_preference,
            bed_size: item.bed_size || '3.5 ฟุต',
            preferred_floors: item.preferred_floors || [],
            start_date: item.start_date,
            end_date: item.end_date,
            special_request: item.special_request || '',
            monthly_rent: item.monthly_rent !== undefined && item.monthly_rent !== null ? item.monthly_rent : ''
        });
        setIsModalOpen(true);
    };

    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        const payload = {
            ...formData,
            monthly_rent: formData.monthly_rent !== '' ? Number(formData.monthly_rent) : null
        };

        if (editingId) {
            const { error } = await supabase.from('waitlists').update(payload).eq('id', editingId);
            if (error) {
                alert(`เกิดข้อผิดพลาด: ${error.message}`);
            } else {
                await logAudit(profile, 'waitlists', 'update', editingId, 'แก้ไขรายการจอง', describeChanges(payload));
                closeModal();
                fetchWaitlist();
            }
        } else {
            const contractId = searchParams.get('contractId');
            // Only attach `contract_id` if we've detected the column exists.
            if (contractId && waitlistsHasContractId === true) {
                (payload as any).contract_id = contractId;
            }
            const { data, error } = await supabase.from('waitlists').insert([payload]).select('id');
            if (error) {
                alert('เกิดข้อผิดพลาดในการบันทึก: ' + error.message);
            } else {
                const newId = data?.[0]?.id ?? null;
                if (newId) await logAudit(profile, 'waitlists', 'create', newId, 'เพิ่มรายการจอง', payload);
                if (contractId) {
                    try {
                        const { data: existing } = await supabase.from('renewal_intentions').select('*').eq('contract_id', contractId).limit(1);
                        const today = new Date();
                        const surveyMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;

                        if (existing && existing.length > 0) {
                            const upd = { intention: 'renew_no_room', note: existing[0].note ?? '', updated_at: new Date().toISOString() };
                            const { error: upErr } = await supabase.from('renewal_intentions').update(upd).eq('id', existing[0].id);
                            if (!upErr) await logAudit(profile, 'renewal_intentions', 'update', existing[0].id, 'อัปเดตความตั้งใจเป็น renew_no_room (หลังเพิ่ม waitlist)', describeChanges(upd));
                        } else {
                            const rec = { contract_id: contractId, room_id: null, tenant_name: payload.name, intention: 'renew_no_room', survey_month: surveyMonth, note: '' };
                            const { data: ins, error: insErr } = await supabase.from('renewal_intentions').insert([rec]).select('id');
                            const newIntId = ins?.[0]?.id ?? null;
                            if (!insErr && newIntId) await logAudit(profile, 'renewal_intentions', 'create', newIntId, 'เพิ่มความตั้งใจเป็น renew_no_room (หลังเพิ่ม waitlist)', rec);
                        }
                    } catch (e) {
                        console.warn('Failed to upsert renewal intention after waitlist create', e);
                    }
                }

                closeModal();
                fetchWaitlist();
            }
        }
    }

    async function deleteItem(id: string) {
        if (!canDelete) {
            alert('คุณไม่มีสิทธิ์ลบรายการนี้');
            return;
        }

        if (confirm('ยืนยันการลบรายการจองนี้?')) {
            const itemToDelete = items.find(item => item.id === id);
            
            const { error } = await supabase.from('waitlists').delete().eq('id', id);
            if (!error) {
                let parentContractId = itemToDelete?.contract_id;
                
                if (!parentContractId && itemToDelete?.name) {
                    const { data: intentData } = await supabase
                        .from('renewal_intentions')
                        .select('contract_id')
                        .eq('tenant_name', itemToDelete.name)
                        .eq('intention', 'renew_no_room')
                        .limit(1);
                    if (intentData && intentData.length > 0) {
                        parentContractId = intentData[0].contract_id;
                    }
                }

                if (parentContractId) {
                    const { error: revertErr } = await supabase
                        .from('renewal_intentions')
                        .update({ intention: 'pending', updated_at: new Date().toISOString() })
                        .eq('contract_id', parentContractId);
                    if (revertErr) {
                        console.warn('Failed to revert parent contract renewal intention:', revertErr);
                    } else {
                        await logAudit(profile, 'renewal_intentions', 'update', parentContractId, 'รีเซ็ตสถานะกลับเป็นรอตอบกลับ (เนื่องจากรายการจองถูกลบ)', { intention: 'pending' });
                    }
                }

                await logAudit(profile, 'waitlists', 'delete', id, 'ลบรายการจอง', null);
                fetchWaitlist();
            } else {
                alert('ไม่สามารถลบรายการได้: ' + error.message);
            }
        }
    }

    const uniqueBuildings = useMemo(
        () => Array.from(new Set(items.map(item => item.building || '').filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
        [items]
    );

    const uniqueFloors = useMemo(
        () => Array.from(new Set(items.map(item => item.floor).filter((f): f is number => f !== null && f !== undefined))).sort((a, b) => Number(a) - Number(b)),
        [items]
    );

    const uniqueRoomTypes = useMemo(
        () => Array.from(new Set(items.map(item => item.room_type).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [items]
    );

    const uniqueKitchens = useMemo(
        () => Array.from(new Set(items.map(item => item.kitchen_type).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [items]
    );

    const uniqueViews = useMemo(
        () => Array.from(new Set(items.map(item => item.view_preference).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b))),
        [items]
    );

    const filteredItems = useMemo(() => {
        return items.filter(item => {
            if (searchQuery.trim()) {
                const term = searchQuery.trim().toLowerCase();
                const nameMatches = item.name?.toLowerCase().includes(term);
                const queueMatches = item.queue_number !== undefined && item.queue_number !== null && String(item.queue_number).includes(term);
                if (!nameMatches && !queueMatches) return false;
            }

            if (startDate) {
                if (!item.start_date) return false;
                const s = new Date(item.start_date);
                s.setHours(0,0,0,0);
                const target = new Date(startDate);
                target.setHours(0,0,0,0);
                if (s.getTime() !== target.getTime()) return false;
            }

            if (filterBuilding && item.building !== filterBuilding) return false;
            if (filterFloor && String(item.floor ?? '') !== filterFloor) return false;
            if (filterRoomType && item.room_type !== filterRoomType) return false;
            if (filterKitchen && item.kitchen_type !== filterKitchen) return false;
            if (filterView && item.view_preference !== filterView) return false;

            return true;
        });
    }, [items, searchQuery, startDate, filterBuilding, filterFloor, filterRoomType, filterKitchen, filterView]);

    const isKitchenDisabled = ['One Bedroom', 'Triple Bedroom', 'One Bedroom Suite'].includes(formData.room_type);
    const isViewDisabled = formData.room_type === 'One Bedroom';

    const formatDateTH = (dateStr?: string | null) => {
        if (!dateStr) return '-';
        const date = new Date(dateStr);
        if (Number.isNaN(date.getTime())) return '-';
        return new Intl.DateTimeFormat('th-TH-u-ca-buddhist', {
            day: 'numeric',
            month: 'short',
            year: 'numeric'
        }).format(date);
    };

    const formatDateDMY = (dateStr?: string | null) => {
        if (!dateStr) return '-';
        const d = new Date(dateStr);
        if (Number.isNaN(d.getTime())) return '-';
        return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
    };

    return (
        <div className="min-h-full flex flex-col">
            {/* Content Area */}
            <div className="flex-1 p-6 md:p-8 max-w-7xl w-full mx-auto space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-semibold text-[#0A2647] tracking-tight">จองไม่ระบุห้อง</h1>
                        <p className="text-sm text-slate-500 mt-1">จัดการคิวลูกค้าที่รอจัดสรรห้องพักตามเงื่อนไขที่ต้องการ</p>
                    </div>
                    {isEditable && (
                        <button
                            onClick={handleAddNew}
                            className="self-start sm:self-auto bg-[#0A2647] hover:bg-[#133863] text-white px-4 py-2.5 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A2647]/30"
                        >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
                            เพิ่มรายการจอง
                        </button>
                    )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex items-center gap-4">
                        <div className="w-11 h-11 bg-slate-100 text-[#0A2647] border border-slate-200/70 rounded-xl flex items-center justify-center shrink-0">
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.03 0 1.9.693 2.166 1.638m-7.377 0A48.536 48.536 0 0 1 12 3m0 0c-1.135 0-2.098.845-2.192 1.976a48.414 48.414 0 0 0-.123 1.829V16.5A2.25 2.25 0 0 0 12 18.75h.75m-3-15h.008v.008H9.75v-.008Zm0 3h.008v.008H9.75V6.75Z" /></svg>
                        </div>
                        <div>
                            <p className="text-xs font-medium text-slate-500 mb-0.5">คิวรอจัดสรร</p>
                            <p className="text-2xl font-semibold text-[#0A2647] tabular-nums">{filteredItems.length} <span className="text-sm font-normal text-slate-500">รายการ</span></p>
                        </div>
                    </div>
                </div>

                <div className="space-y-3">
                    <h2 className="text-base font-semibold text-[#0A2647]">รายการล่าสุด</h2>

                    <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <div className="flex items-center gap-2.5">
                                <label className="text-xs font-medium text-slate-600 whitespace-nowrap">ประเภทห้อง</label>
                                <select value={filterRoomType} onChange={(e) => setFilterRoomType(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none w-full cursor-pointer focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors">
                                    <option value="">ทุกประเภทห้อง</option>
                                    {uniqueRoomTypes.map((type, i) => (
                                        <option key={i} value={type}>{type}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="flex items-center gap-2.5">
                                <label className="text-xs font-medium text-slate-600 whitespace-nowrap">ครัว</label>
                                <select value={filterKitchen} onChange={(e) => setFilterKitchen(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none w-full cursor-pointer focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors">
                                    <option value="">ทุกประเภทครัว</option>
                                    {uniqueKitchens.map((kitchen, i) => (
                                        <option key={i} value={kitchen}>{kitchen}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="flex items-center gap-2.5">
                                <label className="text-xs font-medium text-slate-600 whitespace-nowrap">ทิศ</label>
                                <select value={filterView} onChange={(e) => setFilterView(e.target.value)} className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none w-full cursor-pointer focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors">
                                    <option value="">ทุกทิศ</option>
                                    {uniqueViews.map((view, i) => (
                                        <option key={i} value={view}>{view}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        <div className="pt-3 border-t border-slate-100 flex flex-col md:flex-row items-start md:items-center gap-3">
                            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2.5 flex-1 w-full">
                                <label className="text-xs font-medium text-slate-600 whitespace-nowrap">ค้นหา</label>
                                <input
                                    type="text"
                                    className="w-full sm:max-w-sm bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors"
                                    placeholder="ค้นหาชื่อหรือเลขคิว"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                />
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5">
                                <label className="text-xs font-medium text-slate-600 whitespace-nowrap">วันที่เริ่มสัญญา</label>
                                <input
                                    type="date"
                                    className="bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 transition-colors cursor-pointer"
                                    value={startDate ?? ''}
                                    onChange={e => {
                                        const v = e.target.value;
                                        if (!v) return setStartDate(null);
                                        const [y, m] = v.split('-');
                                        setStartDate(`${y}-${m}-01`);
                                    }}
                                />
                                <button
                                    type="button"
                                    onClick={() => { setStartDate(null); }}
                                    className="bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 border border-slate-200 px-3 py-2 rounded-lg text-xs transition-colors font-medium cursor-pointer"
                                >ล้าง</button>
                            </div>

                            <div className="md:ml-auto text-xs text-slate-500 font-medium tabular-nums">
                                {startDate ? formatDateDMY(startDate) : 'ยังไม่เลือกวันที่'}
                            </div>
                        </div>
                    </div>
                </div>

                {loading ? (
                    <div className="min-h-[40vh] flex items-center justify-center">
                        <div className="w-8 h-8 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        {filteredItems.map((item) => (
                            <div key={item.id} className="bg-white rounded-2xl p-4 md:p-5 flex flex-col md:flex-row md:items-center gap-4 md:gap-5 shadow-xs hover:border-slate-300/80 border border-slate-200/80 transition-colors">

                                <div className="w-11 h-11 rounded-xl bg-slate-100 border border-slate-200/70 text-[#0A2647] items-center justify-center shrink-0 font-semibold text-base tabular-nums hidden md:flex">
                                    {item.queue_number}
                                </div>

                                <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                                    <div className="md:col-span-3">
                                        <h3 className="text-base font-semibold text-slate-900">{item.name}</h3>
                                        {item.special_request ? (
                                            <span className="flex items-start text-xs text-amber-800 font-medium mt-1 whitespace-normal break-words">
                                                <svg className="w-3.5 h-3.5 mr-1.5 shrink-0 mt-0.5 text-amber-600" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" />
                                                </svg>
                                                <span>{item.special_request}</span>
                                            </span>
                                        ) : (
                                            <span className="text-xs text-slate-400 block mt-0.5">ไม่มีรีเควสพิเศษ</span>
                                        )}
                                    </div>

                                    <div className="md:col-span-4 flex flex-wrap gap-1.5">
                                        <span className="inline-flex items-center bg-slate-50 text-slate-700 border border-slate-200/80 text-xs px-2.5 py-1 rounded-md font-medium">
                                            {item.room_type}
                                        </span>
                                        <span className="inline-flex items-center bg-slate-50 text-slate-700 border border-slate-200/80 text-xs px-2.5 py-1 rounded-md font-medium">
                                            {item.kitchen_type}
                                        </span>
                                        {item.view_preference && (
                                            <span className="inline-flex items-center bg-slate-50 text-slate-700 border border-slate-200/80 text-xs px-2.5 py-1 rounded-md font-medium">
                                                {item.view_preference}
                                            </span>
                                        )}
                                        {item.bed_size && (
                                            <span className="inline-flex items-center bg-slate-50 text-slate-700 border border-slate-200/80 text-xs px-2.5 py-1 rounded-md font-medium">
                                                เตียง {item.bed_size}
                                            </span>
                                        )}
                                        {item.preferred_floors && item.preferred_floors.length > 0 && (
                                            <span className="inline-flex items-center bg-slate-50 text-slate-700 border border-slate-200/80 text-xs px-2.5 py-1 rounded-md font-medium tabular-nums">
                                                ชั้น {item.preferred_floors.join(', ')}
                                            </span>
                                        )}
                                    </div>

                                    <div className="md:col-span-2">
                                        <p className="text-xs text-slate-500 font-medium mb-1">ค่าเช่าต่อเดือน</p>
                                        <span className="text-xs font-semibold text-slate-900 bg-slate-50 border border-slate-200/80 px-2.5 py-1 rounded-md inline-block tabular-nums">
                                            {item.monthly_rent ? `${item.monthly_rent.toLocaleString('th-TH')} บาท` : '-'}
                                        </span>
                                    </div>

                                    <div className="md:col-span-3">
                                        <p className="text-xs text-slate-500 font-medium mb-1">ระยะเวลาสัญญา</p>
                                        <p className="text-xs text-slate-700 font-medium bg-slate-50 inline-block px-2.5 py-1 rounded-md border border-slate-200/80 tabular-nums">
                                            {formatDateTH(item.start_date)} - {formatDateTH(item.end_date)}
                                        </p>
                                    </div>
                                </div>

                                {isEditable && (
                                    <div className="flex flex-col gap-2 md:pl-5 md:border-l border-slate-100 pt-3 md:pt-0 border-t md:border-t-0 mt-1 md:mt-0">
                                        {item.allocation_note && (
                                            <div className="rounded-lg bg-amber-50 border border-amber-200/70 px-3 py-1.5 text-xs font-medium text-amber-800 leading-relaxed">
                                                {item.allocation_note}
                                            </div>
                                        )}
                                        <div className="flex items-center gap-1.5">
                                            <button onClick={() => handleEdit(item)} className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-[#0A2647] transition-colors cursor-pointer" title="แก้ไข" aria-label={`แก้ไขคิว ${item.name}`}>
                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125" /></svg>
                                            </button>
                                            {canDelete && (
                                                <button onClick={() => deleteItem(item.id)} className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors cursor-pointer" title="ลบ" aria-label={`ลบคิว ${item.name}`}>
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
                                                </button>
                                            )}

                                            <button onClick={() => router.push(`/allocate/${item.id}`)} className="bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border border-emerald-200/80 hover:border-emerald-600 px-3.5 py-2 rounded-lg text-xs font-medium ml-1 transition-colors flex items-center gap-1.5 cursor-pointer">
                                                จัดสรรห้อง
                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" /></svg>
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                        {filteredItems.length === 0 && (
                            <div className="text-center py-16 text-slate-400 bg-white rounded-2xl border border-slate-200 border-dashed flex flex-col items-center p-6">
                                <div className="w-11 h-11 mb-3 bg-slate-100 border border-slate-200/70 text-slate-400 rounded-xl flex items-center justify-center">
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z" /></svg>
                                </div>
                                <p className="font-medium text-sm text-slate-700">ยังไม่มีรายการจอง</p>
                                <p className="text-xs mt-1 text-slate-400">กดปุ่ม &ldquo;เพิ่มรายการจอง&rdquo; ด้านบนเพื่อเริ่มใช้งาน</p>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Modal Form */}
            {isModalOpen && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-2xl overflow-hidden shadow-lg border border-slate-200">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <h2 className="text-base font-semibold text-[#0A2647]">
                                {editingId ? 'แก้ไขข้อมูลการจอง' : 'สร้างรายการจองใหม่'}
                            </h2>
                            <button
                                onClick={closeModal}
                                aria-label="ปิดหน้าต่าง"
                                className="text-slate-400 hover:text-slate-600 hover:bg-slate-100 p-1.5 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
                            </button>
                        </div>

                        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
                            <div className="grid grid-cols-2 gap-4">
                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ชื่อ-นามสกุล <span className="text-red-500">*</span></label>
                                    <input type="text" required className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors font-medium" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} placeholder="ระบุชื่อลูกค้า" />
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ประเภทห้อง</label>
                                    <select className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors cursor-pointer font-medium" value={formData.room_type} onChange={handleRoomTypeChange}>
                                        <option value="One Bedroom">One Bedroom</option>
                                        <option value="One Bedroom Exclusive">One Bedroom Exclusive</option>
                                        <option value="Triple Bedroom">Triple Bedroom</option>
                                        <option value="One Bedroom Suite">One Bedroom Suite</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ประเภทครัว</label>
                                    <select
                                        disabled={isKitchenDisabled}
                                        className={`w-full border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm outline-none transition-colors font-medium ${isKitchenDisabled ? 'bg-slate-100 text-slate-400 cursor-not-allowed' : 'bg-white text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 cursor-pointer'}`}
                                        value={formData.kitchen_type}
                                        onChange={(e) => setFormData({ ...formData, kitchen_type: e.target.value })}
                                    >
                                        <option value="ครัวหน้า">ครัวหน้า</option>
                                        <option value="ครัวหลัง">ครัวหลัง</option>
                                        <option value="ไม่ระบุ">ไม่ระบุ</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ขนาดเตียง</label>
                                    <select className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors cursor-pointer font-medium" value={formData.bed_size} onChange={(e) => setFormData({ ...formData, bed_size: e.target.value })}>
                                        <option value="3.5 ฟุต">3.5 ฟุต</option>
                                        <option value="7 ฟุต">7 ฟุต</option>
                                        <option value="ไม่ระบุ">ไม่ระบุ</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ทิศที่ต้องการ</label>
                                    {formData.room_type === 'One Bedroom' ? (
                                        <select disabled className="w-full bg-slate-100 text-slate-400 border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm outline-none cursor-not-allowed font-medium" value="ทิศตะวันออก">
                                            <option value="ทิศตะวันออก">ทิศตะวันออก</option>
                                        </select>
                                    ) : (
                                        <select className="w-full bg-white text-slate-800 border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors cursor-pointer font-medium" value={formData.view_preference} onChange={(e) => setFormData({ ...formData, view_preference: e.target.value })}>
                                            <option value="ทิศตะวันออก">ทิศตะวันออก</option>
                                            <option value="ทิศตะวันตก">ทิศตะวันตก</option>
                                            <option value="ไม่ระบุ">ไม่ระบุ</option>
                                        </select>
                                    )}
                                </div>

                                <div className="col-span-2 bg-slate-50 border border-slate-200 rounded-xl p-4">
                                    <div className="flex items-center justify-between flex-wrap gap-3 mb-3">
                                        <label className="block text-xs font-medium text-slate-700">
                                            ชั้นที่ต้องการ (2-7) <span className="text-xs font-normal text-slate-400 ml-1">เลือกได้มากกว่า 1 ชั้น</span>
                                        </label>

                                        <label className="flex items-center gap-1.5 cursor-pointer bg-white border border-slate-200 px-2.5 py-1 rounded-md hover:bg-slate-50 transition-colors">
                                            <input
                                                type="checkbox"
                                                className="w-3.5 h-3.5 accent-[#0A2647] rounded border-slate-300 cursor-pointer"
                                                checked={isAllSelected}
                                                onChange={handleSelectAllFloors}
                                            />
                                            <span className={`text-xs font-medium ${isAllSelected ? 'text-[#0A2647]' : 'text-slate-600'}`}>
                                                เลือกทั้งหมด
                                            </span>
                                        </label>
                                    </div>

                                    <div className="flex flex-wrap gap-2.5">
                                        {allFloors.map((floor) => (
                                            <label key={floor} className={`flex items-center gap-2 px-3.5 py-2 rounded-lg cursor-pointer transition-colors border ${formData.preferred_floors.includes(floor) ? 'bg-white border-[#0A2647] ring-1 ring-[#0A2647]' : 'bg-white border-slate-200 hover:bg-slate-100/70'}`}>
                                                <input
                                                    type="checkbox"
                                                    className="w-4 h-4 accent-[#0A2647] rounded border-slate-300 cursor-pointer"
                                                    checked={formData.preferred_floors.includes(floor)}
                                                    onChange={() => handleFloorToggle(floor)}
                                                />
                                                <span className={`text-sm font-medium tabular-nums ${formData.preferred_floors.includes(floor) ? 'text-[#0A2647]' : 'text-slate-600'}`}>
                                                    ชั้น {floor}
                                                </span>
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">เริ่มสัญญา (เริ่มวันที่ 1 เสมอ)</label>
                                    <input type="date" required className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors font-medium cursor-pointer" value={formData.start_date} onChange={handleStartDateChange} />
                                    <p className="mt-1.5 text-xs text-slate-500 tabular-nums">{formData.start_date ? formatDateTH(formData.start_date) : 'วันที่ไทยจะแสดงเมื่อเลือกวันเริ่มต้น'}</p>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">สิ้นสุดสัญญา (อัตโนมัติ 1 ปี)</label>
                                    <input type="date" required className="w-full bg-slate-100 border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-500 outline-none cursor-not-allowed font-medium" value={formData.end_date} readOnly />
                                    <p className="mt-1.5 text-xs text-slate-500 tabular-nums">{formData.end_date ? formatDateTH(formData.end_date) : 'วันที่ไทยจะแสดงเมื่อวันเริ่มต้นถูกเลือกแล้ว'}</p>
                                </div>

                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ค่าเช่าต่อเดือน (บาท)</label>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors font-semibold tabular-nums"
                                        value={
                                            formData.monthly_rent
                                                ? Number(formData.monthly_rent).toLocaleString("en-US")
                                                : ""
                                        }
                                        onChange={(e) => {
                                            const value = e.target.value.replace(/,/g, "").replace(/\D/g, "");

                                            setFormData({
                                                ...formData,
                                                monthly_rent: value,
                                            });
                                        }}
                                        placeholder="เช่น 17,000"
                                    />
                                </div>

                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-slate-600 mb-1.5">ความต้องการพิเศษอื่นๆ</label>
                                    <textarea rows={2} className="w-full bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors resize-none" value={formData.special_request} onChange={(e) => setFormData({ ...formData, special_request: e.target.value })} placeholder="เช่น ใกล้บันไดหนีไฟ, ห้องมุม" />
                                </div>
                            </div>

                            <div className="flex gap-3 pt-4 border-t border-slate-100">
                                <button type="button" onClick={closeModal} className="flex-1 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer">ยกเลิก</button>
                                <button type="submit" className="flex-1 bg-[#0A2647] hover:bg-[#133863] text-white px-4 py-2.5 rounded-lg text-sm font-medium flex items-center gap-2 justify-center transition-colors cursor-pointer">
                                    {editingId ? 'บันทึกการเปลี่ยนแปลง' : 'ยืนยันการเพิ่มคิว'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}