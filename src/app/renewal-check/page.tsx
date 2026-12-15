'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canEditPage } from '../../lib/permissions';
import { logAudit, describeChanges } from '../../lib/audit';

const formatDateTH = (dateStr: string) => {
    if (!dateStr) return '-';
    return new Date(dateStr).toLocaleDateString('th-TH', {
        day: 'numeric', month: 'short', year: '2-digit'
    });
};

const getDaysUntil = (dateStr: string) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(dateStr);
    target.setHours(0, 0, 0, 0);
    return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
};

type Intention = 'pending' | 'not_asked' | 'renew' | 'renew_no_room' | 'not_renew';

export default function RenewalCheckPage() {
    const router = useRouter();
    const { profile } = useAuth();
    const userCanEdit = canEditPage(profile, 'renewal_check');
    const [contracts, setContracts] = useState<any[]>([]);
    const [rooms, setRooms] = useState<any[]>([]);
    const [intentions, setIntentions] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState<string | null>(null);

    // Month filter: how many months ahead to look ('all' for no upper bound)
    const [monthsAhead, setMonthsAhead] = useState('3');
    // View mode: group by month or sort by room
    const [viewMode, setViewMode] = useState<'byMonth' | 'byRoom'>('byMonth');

    // Search filter: room number or tenant name
    const [searchQuery, setSearchQuery] = useState('');

    // Intention filter: filter by renewal intention status
    const [intentionFilter, setIntentionFilter] = useState<Intention | 'all'>('all');

    // Modals state
    const [noteModal, setNoteModal] = useState<{ contractId: string; roomId: string; tenantName: string; currentNote: string } | null>(null);
    const [noteInput, setNoteInput] = useState('');

    // Move out date edit modal state
    const [editMoveOutDateModal, setEditMoveOutDateModal] = useState<{ contractId: string; currentMoveOutDate: string; maxDate: string } | null>(null);
    const [editMoveOutDate, setEditMoveOutDate] = useState('');
    const [editMoveOutDateError, setEditMoveOutDateError] = useState<string | null>(null);

    // Confirmation Modal state
    const [confirmModal, setConfirmModal] = useState<{
        contractId: string;
        roomId: string;
        tenantName: string;
        intention: Intention;
    } | null>(null);
    const [notRenewMoveOutDate, setNotRenewMoveOutDate] = useState('');
    const [notRenewDateError, setNotRenewDateError] = useState<string | null>(null);

    const getContractById = (contractId: string) => contracts.find(c => c.id === contractId);
    const isMoveOutDateValid = (date: string, maxDate: string) => {
        if (!date || !maxDate) return false;
        const parsed = new Date(date);
        const max = new Date(maxDate);
        parsed.setHours(0, 0, 0, 0);
        max.setHours(0, 0, 0, 0);
        return parsed.getTime() <= max.getTime();
    };

    useEffect(() => {
        fetchData();
    }, []);

    async function fetchData() {
        setLoading(true);
        const [{ data: cData }, { data: rData }, { data: iData }] = await Promise.all([
            supabase.from('contracts').select('*').order('contract_end_date'),
            supabase.from('rooms').select('*').order('room_number'),
            supabase.from('renewal_intentions').select('*'),
        ]);
        if (cData) setContracts(cData);
        if (rData) setRooms(rData);
        if (iData) setIntentions(iData);

        if (cData && iData) {
            const existingContractIds = new Set(iData.map((item: any) => item.contract_id));
            const missingContracts = cData.filter((contract: any) => contract.id && !existingContractIds.has(contract.id));
                if (missingContracts.length > 0) {
                const today = new Date();
                const surveyMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
                const inserts = missingContracts.map((contract: any) => {
                    const today = new Date();
                    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
                    const isDateInRange = (start?: string, end?: string) => !!start && !!end && start <= todayStr && todayStr <= end;
                    const currentRoomId = contract.move_to_room_id && isDateInRange(contract.move_start_date, contract.move_end_date)
                        ? contract.move_to_room_id
                        : contract.temp_room_id && isDateInRange(contract.temp_start_date, contract.temp_end_date)
                            ? contract.temp_room_id
                            : (contract.main_room_id || null);

                    return {
                        contract_id: contract.id,
                        room_id: currentRoomId,
                        tenant_name: contract.tenant_name || '',
                        intention: 'not_asked',
                        survey_month: surveyMonth,
                        note: '',
                    };
                });
                const { error: insertError } = await supabase.from('renewal_intentions').insert(inserts);
                if (insertError) {
                    console.warn('Failed to backfill renewal intentions', insertError.message);
                } else {
                    const { data: refreshed } = await supabase.from('renewal_intentions').select('*');
                    if (refreshed) setIntentions(refreshed);
                }
            }

            // Backfill existing renewal_intentions rows that are missing room_id
            const intentsMissingRoom = (iData || []).filter((it: any) => !it.room_id && it.contract_id);
            if (intentsMissingRoom.length > 0) {
                for (const it of intentsMissingRoom) {
                    const contract = cData.find((c: any) => c.id === it.contract_id);
                    if (!contract) continue;
                    const today = new Date();
                    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
                    const isDateInRange = (start?: string, end?: string) => !!start && !!end && start <= todayStr && todayStr <= end;
                    const currentRoomId = contract.move_to_room_id && isDateInRange(contract.move_start_date, contract.move_end_date)
                        ? contract.move_to_room_id
                        : contract.temp_room_id && isDateInRange(contract.temp_start_date, contract.temp_end_date)
                            ? contract.temp_room_id
                            : (contract.main_room_id || null);

                    if (!currentRoomId) continue;
                    const { error: updateErr } = await supabase
                        .from('renewal_intentions')
                        .update({ room_id: currentRoomId })
                        .eq('id', it.id);
                    if (updateErr) {
                        console.warn('Failed to update renewal_intentions.room_id for id', it.id, updateErr.message);
                    } else {
                        await logAudit(profile, 'renewal_intentions', 'update', it.id, 'backfill room_id', { room_id: currentRoomId });
                    }
                }
                const { data: refreshed2 } = await supabase.from('renewal_intentions').select('*');
                if (refreshed2) setIntentions(refreshed2);
            }
        }

        setLoading(false);
    }

    const getRoom = (roomId: string) => rooms.find(r => r.id === roomId);

    const getIntention = (contractId: string): any | null => {
        return intentions.find(i => i.contract_id === contractId) || null;
    };

    const getCurrentRoomId = (contract: any) => {
        const today = new Date();
        const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const isDateInRange = (start?: string, end?: string) => !!start && !!end && start <= todayStr && todayStr <= end;
        if (contract.move_to_room_id && isDateInRange(contract.move_start_date, contract.move_end_date)) {
            return contract.move_to_room_id;
        }
        if (contract.temp_room_id && isDateInRange(contract.temp_start_date, contract.temp_end_date)) {
            return contract.temp_room_id;
        }
        return contract.main_room_id || '';
    };

    // Filter contracts that expire within X months (or all upcoming if 'all')
    const expiringContracts = useMemo(() => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const monthsAheadNum = monthsAhead === 'all' ? null : Number(monthsAhead);
        const cutoff = monthsAheadNum !== null ? new Date(today) : null;
        if (cutoff && monthsAheadNum !== null) cutoff.setMonth(cutoff.getMonth() + monthsAheadNum);

        return contracts
            .filter(c => {
                if (!c.contract_end_date) return false;
                const end = new Date(c.contract_end_date);
                end.setHours(0, 0, 0, 0);
                if (monthsAheadNum === null) {
                    // 'all' -> include every contract regardless of date
                    return true;
                }
                return end >= today && end <= (cutoff as Date);
            })
            .filter(c => {
                // Apply intention filter
                if (intentionFilter === 'all') return true;
                const intention = getIntention(c.id)?.intention || 'not_asked';
                return intention === intentionFilter;
            })
            .filter(c => {
                const query = searchQuery.trim().toLowerCase();
                if (!query) return true;
                const roomNumber = String(getRoom(getCurrentRoomId(c))?.room_number ?? '').toLowerCase();
                const tenantName = String(c.tenant_name ?? '').toLowerCase();
                return roomNumber.includes(query) || tenantName.includes(query);
            })
            .sort((a, b) => {
                const roomA = getRoom(getCurrentRoomId(a))?.room_number ?? '';
                const roomB = getRoom(getCurrentRoomId(b))?.room_number ?? '';
                const numA = Number(roomA);
                const numB = Number(roomB);
                if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
                    return numA - numB;
                }
                return String(roomA).localeCompare(String(roomB), undefined, { numeric: true, sensitivity: 'base' });
            });
    }, [contracts, monthsAhead, rooms, intentions, intentionFilter, searchQuery]);

    const deleteRenewalChildContracts = async (parentContractId: string) => {
        const { data: childContracts, error: fetchError } = await supabase
            .from('contracts')
            .select('id')
            .eq('parent_contract_id', parentContractId);
        if (fetchError) {
            alert('เกิดข้อผิดพลาดเมื่อค้นหาสัญญาต่ออายุเพื่อจะลบ: ' + fetchError.message);
            return false;
        }
        if (!childContracts || childContracts.length === 0) return true;

        const childIds = childContracts.map((c: any) => c.id);

        // Delete associated renewal_intentions first to prevent foreign key constraint violations
        const { error: delIntentionError } = await supabase
            .from('renewal_intentions')
            .delete()
            .in('contract_id', childIds);
        if (delIntentionError) {
            console.warn('Failed to delete associated renewal intentions for child contracts', delIntentionError);
        }

        const { error: deleteError } = await supabase
            .from('contracts')
            .delete()
            .in('id', childIds);
        if (deleteError) {
            alert('เกิดข้อผิดพลาดเมื่อพยายามลบสัญญาต่ออายุที่สร้างไว้: ' + deleteError.message);
            return false;
        }

        for (const child of childContracts) {
            if (child?.id) {
                await logAudit(profile, 'contracts', 'delete', child.id, 'ลบสัญญาต่ออายุที่สร้างไว้เมื่อเปลี่ยนความตั้งใจ', null);
            }
        }
        return true;
    };

    const deleteRenewalWaitlists = async (contractId: string) => {
        // Try deleting by contract_id first. If the column doesn't exist in the DB,
        // fall back to deleting by tenant name and start/end dates derived from the contract.
        const tryDeleteByContractId = async () => {
            const { error } = await supabase
                .from('waitlists')
                .delete()
                .eq('contract_id', contractId);
            return error;
        };

        const err = await tryDeleteByContractId();
        if (!err) return true;

        // If the error indicates the column doesn't exist, attempt a safer fallback.
        const combined = `${String(err.message || '')} ${String((err as any)?.details || '')}`.toLowerCase();
        // Postgres undefined_column has code 42703; also handle Supabase schema-cache messages
        if ((err as any)?.code === '42703' || (combined.includes('contract_id') && (combined.includes('does not exist') || combined.includes('could not find') || combined.includes('schema cache') || combined.includes('column') || combined.includes('missing')))) {
            // Fetch contract to get tenant name and contract_end_date
            const { data: contractData, error: cErr } = await supabase
                .from('contracts')
                .select('*')
                .eq('id', contractId)
                .single();
            if (cErr || !contractData) {
                alert('เกิดข้อผิดพลาดเมื่อพยายามลบ waitlist: ไม่สามารถดึงข้อมูลสัญญาได้ ' + (cErr?.message ?? ''));
                return false;
            }

            const tenantName = contractData.tenant_name || '';
            let startStr: string | null = null;
            let endStr: string | null = null;
            if (contractData.contract_end_date) {
                const newStart = new Date(contractData.contract_end_date);
                newStart.setDate(newStart.getDate() + 1);
                startStr = newStart.toISOString().split('T')[0];

                const calcEnd = new Date(startStr);
                calcEnd.setFullYear(calcEnd.getFullYear() + 1);
                calcEnd.setDate(calcEnd.getDate() - 1);
                endStr = calcEnd.toISOString().split('T')[0];
            }

            // Build delete query using known fields (`name`, `start_date`, `end_date`).
            // Avoid referencing `tenant_name` which does not exist in the current schema.
            if (!tenantName && !startStr && !endStr) {
                // Nothing safe to match on — do not delete entire table
                alert('ไม่สามารถลบ waitlist โดย fallback: ไม่มีข้อมูลเพียงพอสำหรับระบุรายการ');
                return false;
            }

            let query: any = supabase.from('waitlists').delete();
            if (tenantName) query = query.eq('name', tenantName);
            if (startStr) query = query.eq('start_date', startStr);
            if (endStr) query = query.eq('end_date', endStr);

            const { error: delErr } = await query;
            if (delErr) {
                alert('เกิดข้อผิดพลาดเมื่อพยายามลบ waitlist โดย fallback: ' + delErr.message);
                return false;
            }

            return true;
        }

        // Other errors: surface them
        alert('เกิดข้อผิดพลาดเมื่อพยายามลบ waitlist ที่สร้างจาก renewal_no_room: ' + err.message);
        return false;
    };

    const upsertIntention = async (contractId: string, roomId: string, tenantName: string, intention: Intention, note?: string, plannedMoveOutDate?: string) => {
        setSaving(contractId);

        if (intention === 'not_renew' && plannedMoveOutDate) {
            const contract = getContractById(contractId);
            if (contract) {
                const fieldToUpdate = contract.move_end_date ? 'move_end_date' : 'main_end_date';
                const contractUpdate: Record<string, string> = { [fieldToUpdate]: plannedMoveOutDate };
                const { error: contractError } = await supabase
                    .from('contracts')
                    .update(contractUpdate)
                    .eq('id', contractId);
                if (contractError) {
                    alert('เกิดข้อผิดพลาดเมื่อบันทึกวันที่คาดว่าจะย้ายออก: ' + contractError.message);
                    setSaving(null);
                    return;
                }
                await logAudit(profile, 'contracts', 'update', contractId, 'ปรับวันที่คาดว่าจะย้ายออก', describeChanges(contractUpdate));
            }
        }

        const existing = getIntention(contractId);
        // If an existing intention had created a renewal (either `renew` or `renew_no_room`),
        // and the new intention is different from the existing one, remove created renewal artifacts.
        const shouldRemoveCreatedRenewalContract = !!existing &&
            (existing.intention === 'renew' || existing.intention === 'renew_no_room') &&
            (intention !== existing.intention);

        if (shouldRemoveCreatedRenewalContract) {
            if (existing.intention === 'renew_no_room') {
                const deletedWaitlist = await deleteRenewalWaitlists(contractId);
                if (!deletedWaitlist) {
                    setSaving(null);
                    return;
                }
            }

            const deletedContract = await deleteRenewalChildContracts(contractId);
            if (!deletedContract) {
                setSaving(null);
                return;
            }
        }

        if (existing) {
            const updatePayload = { intention, note: note ?? existing.note, updated_at: new Date().toISOString() };
            const { error } = await supabase
                .from('renewal_intentions')
                .update(updatePayload)
                .eq('id', existing.id);
            if (error) {
                alert('เกิดข้อผิดพลาด: ' + error.message);
                setSaving(null);
                return;
            } else {
                await logAudit(profile, 'renewal_intentions', 'update', existing.id, 'อัปเดตความตั้งใจต่อสัญญา', describeChanges(updatePayload));
            }
        } else {
            const today = new Date();
            const surveyMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
            const payload = { contract_id: contractId, room_id: roomId, tenant_name: tenantName, intention, survey_month: surveyMonth, note: note ?? '' };
            const { data, error } = await supabase
                .from('renewal_intentions')
                .insert([payload])
                .select('id');
            if (error) {
                alert('เกิดข้อผิดพลาด: ' + error.message);
                setSaving(null);
                return;
            } else {
                const newId = data?.[0]?.id ?? null;
                if (newId) await logAudit(profile, 'renewal_intentions', 'create', newId, 'เพิ่มความตั้งใจต่อสัญญา', payload);
            }
        }

        await fetchData();
        setSaving(null);
        setConfirmModal(null); // ปิด popup หลังบันทึกสำเร็จ

        // NOTE: navigation for renew / renew_no_room is handled by the caller
        // (we don't navigate here so that status changes only after a new
        // contract is actually created elsewhere in the app)
    };

    const handleSaveNote = async () => {
        if (!noteModal) return;
        const existing = getIntention(noteModal.contractId);
        await upsertIntention(
            noteModal.contractId,
            noteModal.roomId,
            noteModal.tenantName,
            existing?.intention || 'not_asked',
            noteInput
        );
        setNoteModal(null);
    };

    const handleSaveMoveOutDate = async () => {
        if (!editMoveOutDateModal) return;
        const contract = getContractById(editMoveOutDateModal.contractId);
        if (!contract) return;

        const fieldToUpdate = contract.move_end_date ? 'move_end_date' : 'main_end_date';
        const contractUpdate: Record<string, string> = { [fieldToUpdate]: editMoveOutDate };
        const { error: contractError } = await supabase
            .from('contracts')
            .update(contractUpdate)
            .eq('id', editMoveOutDateModal.contractId);
        if (contractError) {
            setEditMoveOutDateError('เกิดข้อผิดพลาดในการบันทึก: ' + contractError.message);
            return;
        }
        await logAudit(profile, 'contracts', 'update', editMoveOutDateModal.contractId, 'แก้ไขวันที่คาดว่าจะย้ายออก', describeChanges(contractUpdate));
        await fetchData();
        setEditMoveOutDateModal(null);
        setEditMoveOutDate('');
        setEditMoveOutDateError(null);
    };

    const intentionConfig: Record<Intention, { label: string; color: string; bg: string; border: string; icon: (props?: { className?: string }) => React.ReactNode; btnHover: string }> = {
        pending: { 
            label: 'รอตอบกลับ', 
            color: 'text-amber-700', 
            bg: 'bg-amber-50', 
            border: 'border-amber-300', 
            icon: (props) => (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className={props?.className}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                </svg>
            ), 
            btnHover: 'hover:bg-amber-500 hover:text-white hover:border-amber-500' 
        },
        not_asked: { 
            label: 'ยังไม่สอบถาม', 
            color: 'text-slate-700', 
            bg: 'bg-slate-50', 
            border: 'border-slate-300', 
            icon: (props) => (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className={props?.className}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z" />
                </svg>
            ), 
            btnHover: 'hover:bg-slate-500 hover:text-white hover:border-slate-500' 
        },
        renew: { 
            label: 'ต่อสัญญาห้องเดิม', 
            color: 'text-emerald-700', 
            bg: 'bg-emerald-50', 
            border: 'border-emerald-300', 
            icon: (props) => (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className={props?.className}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
                </svg>
            ), 
            btnHover: 'hover:bg-emerald-500 hover:text-white hover:border-emerald-500' 
        },
        renew_no_room: { 
            label: 'ต่อสัญญาไม่ระบุห้อง', 
            color: 'text-sky-700', 
            bg: 'bg-sky-50', 
            border: 'border-sky-300', 
            icon: (props) => (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className={props?.className}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
                </svg>
            ), 
            btnHover: 'hover:bg-sky-500 hover:text-white hover:border-sky-500' 
        },
        not_renew: { 
            label: 'ไม่ต่อสัญญา', 
            color: 'text-red-700', 
            bg: 'bg-red-50', 
            border: 'border-red-300', 
            icon: (props) => (
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className={props?.className}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15M12 9l-3 3m0 0 3 3m-3-3h12.75" />
                </svg>
            ), 
            btnHover: 'hover:bg-red-500 hover:text-white hover:border-red-500' 
        },
    };

    const stats = useMemo(() => {
        const pending = expiringContracts.filter(c => getIntention(c.id)?.intention === 'pending').length;

        // เริ่มต้นเป็น not_asked หากยังไม่มี record
        const notAsked = expiringContracts.filter(c => {
            const intention = getIntention(c.id)?.intention || 'not_asked';
            return intention === 'not_asked';
        }).length;

        const renew = expiringContracts.filter(c => {
            const intention = getIntention(c.id)?.intention;
            return intention === 'renew' || intention === 'renew_no_room';
        }).length;
        
        const notRenew = expiringContracts.filter(c => getIntention(c.id)?.intention === 'not_renew').length;
        
        // อย่าลืมส่งคืนค่า notAsked ออกไปด้วย
        return { pending, notAsked, renew, notRenew, total: expiringContracts.length };
    }, [expiringContracts, intentions]);

    const grouped = useMemo(() => {
        const overdue = expiringContracts.filter(c => getDaysUntil(c.contract_end_date) < 0);
        const urgent = expiringContracts.filter(c => { const d = getDaysUntil(c.contract_end_date); return d >= 0 && d <= 30; });
        const soon = expiringContracts.filter(c => { const d = getDaysUntil(c.contract_end_date); return d > 30 && d <= 60; });
        const upcoming = expiringContracts.filter(c => getDaysUntil(c.contract_end_date) > 60);
        return { overdue, urgent, soon, upcoming };
    }, [expiringContracts]);

    const monthBuckets = useMemo(() => {
        const map: Record<string, any[]> = {};
        expiringContracts.forEach(c => {
            const d = new Date(c.contract_end_date);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            if (!map[key]) map[key] = [];
            map[key].push(c);
        });
        // sort keys ascending
        const keys = Object.keys(map).sort();
        return keys.map(k => ({ key: k, items: map[k] }));
    }, [expiringContracts]);

    const renderContractCard = (contract: any, index: number) => {
        const currentRoomId = getCurrentRoomId(contract);
        const room = getRoom(currentRoomId);
        const intention = getIntention(contract.id);
        const currentIntention: Intention = intention?.intention || 'not_asked';
        const cfg = intentionConfig[currentIntention] ?? intentionConfig['not_asked'];
        const days = getDaysUntil(contract.contract_end_date);
        const isSaving = saving === contract.id;

        const urgencyColor = days < 0
            ? 'border-l-red-500'
            : days <= 30
                ? 'border-l-orange-400'
                : days <= 60
                    ? 'border-l-amber-400'
                    : 'border-l-blue-400';

        return (
            <div
                key={contract.id}
                className={`bg-white rounded-2xl border border-slate-200/80 border-l-4 ${urgencyColor} shadow-xs hover:border-slate-300/80 transition-colors duration-150 p-4 flex flex-col gap-3`}
            >
                <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-600 font-medium flex items-center justify-center text-xs tabular-nums">
                            {index}
                        </div>
                        {/* Room badge */}
                        <button
                            type="button"
                            onClick={() => room?.id && router.push(`/bookings?roomId=${room.id}`)}
                            disabled={!room}
                            className={`w-14 h-14 rounded-xl border flex flex-col items-center justify-center shrink-0 transition-colors ${room ? (currentIntention === 'not_renew' ? 'bg-red-50/80 border-red-200/70 text-red-700 hover:bg-red-100/70 cursor-pointer' : currentIntention === 'renew' ? 'bg-emerald-50/80 border-emerald-200/70 text-emerald-700 hover:bg-emerald-100/70 cursor-pointer' : 'bg-amber-50/80 border-amber-200/70 text-amber-800 hover:bg-amber-100/70 cursor-pointer') : 'bg-slate-50 border-slate-200/70 text-slate-400 cursor-default opacity-60'}`}
                        >
                            <span className="text-xs font-normal opacity-80 leading-none">ห้อง</span>
                            <span className="font-semibold text-base tabular-nums mt-0.5">{room?.room_number || '-'}</span>
                        </button>
                    </div>

                    <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                            <h3 className="text-base font-semibold text-slate-900">{contract.tenant_name}</h3>
                            <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-0.5 rounded-md border ${cfg.bg} ${cfg.color} ${cfg.border}`}>
                                {cfg.icon({ className: 'w-3.5 h-3.5 shrink-0' })} {cfg.label}
                            </span>
                            {isSaving && (
                                <span className="text-xs font-medium text-slate-500 bg-slate-100 px-2.5 py-0.5 rounded-md">
                                    กำลังบันทึก...
                                </span>
                            )}
                            {currentIntention === 'not_renew' && (contract.move_end_date || contract.main_end_date) && (
                                <span className="text-xs font-medium text-red-700 bg-red-50 px-2.5 py-0.5 rounded-md border border-red-200/70 tabular-nums">
                                    ย้ายออก: {formatDateTH(contract.move_end_date || contract.main_end_date)}
                                </span>
                            )}
                        </div>

                        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-500">
                            {room && (
                                <span className="flex items-center gap-1.5">
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4 text-slate-400" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 21h19.5m-18-18v18m10.5-18v18m6-13.5V21M6.75 6.75h.75m-.75 3h.75m-.75 3h.75m3-6h.75m-.75 3h.75m-.75 3h.75M6.75 21v-3.375c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21M3 3h12m-.75 4.5H21m-3.75 3.75H21m-3.75 3.75H21" />
                                    </svg>
                                    {room.room_type || '-'} · {room.kitchen_type || '-'} · ชั้น {room.floor || '-'}
                                </span>
                            )}
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600 tabular-nums">
                            <span className="flex items-center gap-1.5">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4 text-slate-400" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
                                </svg>
                                {formatDateTH(contract.contract_start_date)} → {formatDateTH(contract.contract_end_date)}
                            </span>
                            <span className={`text-xs font-medium px-2 py-0.5 rounded-md ${days < 0 ? 'bg-red-50 text-red-700' :
                                days <= 30 ? 'bg-orange-50 text-orange-700' :
                                    days <= 60 ? 'bg-amber-50 text-amber-800' :
                                        'bg-slate-100 text-slate-700'
                                }`}>
                                {days < 0 ? `เลยกำหนด ${Math.abs(days)} วัน` : days === 0 ? 'หมดวันนี้' : `เหลืออีก ${days} วัน`}
                            </span>
                        </div>

                        {intention?.note && (
                            <div className="mt-2.5 text-sm text-slate-600 bg-slate-50 rounded-lg px-3.5 py-2 border border-slate-200/70 border-l-2 border-l-slate-400 flex items-start gap-2">
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4 mt-0.5 text-slate-400 shrink-0" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
                                </svg>
                                <span>{intention.note}</span>
                            </div>
                        )}
                    </div>
                </div>

                {/* Bottom row: action buttons */}
                <div className="flex flex-wrap gap-2 pt-3 border-t border-slate-100">
                    {userCanEdit ? (
                        <>
                            {(['not_asked', 'pending', 'renew', 'renew_no_room', 'not_renew'] as Intention[]).map((action) => {
                                const isCurrent = currentIntention === action;
                                const actionCfg = intentionConfig[action];

                                let activeClasses = "";
                                if (isCurrent) {
                                    if (action === 'pending' || action === 'not_asked') activeClasses = "bg-amber-600 text-white border-amber-600";
                                    if (action === 'renew') activeClasses = "bg-emerald-600 text-white border-emerald-600";
                                    if (action === 'renew_no_room') activeClasses = "bg-sky-600 text-white border-sky-600";
                                    if (action === 'not_renew') activeClasses = "bg-red-600 text-white border-red-600";
                                } else {
                                    activeClasses = `bg-white text-slate-600 border-slate-200 ${actionCfg.btnHover}`;
                                }

                                return (
                                    <button
                                        key={action}
                                        type="button"
                                        disabled={isSaving}
                                        onClick={() => {
                                            if (!isCurrent) {
                                                setConfirmModal({
                                                    contractId: contract.id,
                                                    roomId: contract.main_room_id,
                                                    tenantName: contract.tenant_name,
                                                    intention: action
                                                });
                                                if (action === 'not_renew') {
                                                    setNotRenewMoveOutDate(contract.move_end_date || contract.main_end_date || contract.contract_end_date || '');
                                                    setNotRenewDateError(null);
                                                }
                                            }
                                        }}
                                        className={`inline-flex items-center justify-center gap-1.5 flex-1 min-w-[105px] px-3 py-2 rounded-lg text-xs font-medium border transition-colors duration-150 cursor-pointer ${activeClasses} disabled:opacity-50 disabled:cursor-not-allowed`}
                                    >
                                        {actionCfg.icon({ className: 'w-4 h-4 shrink-0' })}
                                        <span>{actionCfg.label}</span>
                                    </button>
                                );
                            })}

                            <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => {
                                    setNoteModal({ contractId: contract.id, roomId: contract.main_room_id, tenantName: contract.tenant_name, currentNote: intention?.note || '' });
                                    setNoteInput(intention?.note || '');
                                }}
                                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-200 text-slate-600 hover:border-[#0A2647]/40 hover:text-[#0A2647] hover:bg-slate-50 transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                                title="เพิ่มหมายเหตุ"
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
                                </svg>
                                <span>หมายเหตุ</span>
                            </button>

                            {currentIntention === 'not_renew' && (
                                <button
                                    type="button"
                                    disabled={isSaving}
                                    onClick={() => {
                                        const maxDate = contract.contract_end_date || '';
                                        setEditMoveOutDateModal({
                                            contractId: contract.id,
                                            currentMoveOutDate: contract.move_end_date || contract.main_end_date || '',
                                            maxDate
                                        });
                                        setEditMoveOutDate(contract.move_end_date || contract.main_end_date || '');
                                        setEditMoveOutDateError(null);
                                    }}
                                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-red-200 text-red-600 hover:bg-red-50 transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                                    title="แก้ไขวันที่ย้ายออก"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4" aria-hidden="true">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
                                    </svg>
                                    <span>แก้ไขวันที่ย้าย</span>
                                </button>
                            )}
                        </>
                    ) : (
                        <div className={`inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md border ${cfg.bg} ${cfg.color} ${cfg.border}`}>
                            {cfg.icon({ className: 'w-3.5 h-3.5 shrink-0' })} {cfg.label}
                        </div>
                    )}
                </div>
            </div>
        );
    };

    const renderGroup = (title: string, icon: React.ReactNode, color: string, list: any[]) => {
        if (list.length === 0) return null;
        return (
            <div className="mb-8">
                <div className="flex items-center gap-2.5 mb-4">
                    <div className="w-8 h-8 rounded-lg bg-white border border-slate-200/80 flex items-center justify-center">
                        {icon}
                    </div>
                    <h2 className={`text-base font-semibold ${color}`}>{title}</h2>
                    <span className="text-xs text-slate-600 font-medium bg-white border border-slate-200 px-2.5 py-0.5 rounded-md tabular-nums">
                        {list.length} รายการ
                    </span>
                </div>
                <div className="flex flex-col gap-3">
                    {list.map((c, idx) => renderContractCard(c, idx + 1))}
                </div>
            </div>
        );
    };

    return (
        <div className="min-h-full flex flex-col">
            <div className="flex-1 p-6 md:p-8 max-w-7xl mx-auto w-full space-y-6">
                {/* Stats */}
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                    {[
                        {
                            label: 'ใกล้หมดทั้งหมด',
                            value: stats.total,
                            icon: (
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.03 0 1.9.693 2.166 1.638m-7.377 0A48.536 48.536 0 0 1 12 3m0 0c-1.135 0-2.098.845-2.192 1.976a48.414 48.414 0 0 0-.123 1.829V16.5A2.25 2.25 0 0 0 12 18.75h.75m-3-15h.008v.008H9.75v-.008Zm0 3h.008v.008H9.75V6.75Z" />
                                </svg>
                            ),
                            iconBg: 'bg-slate-100 text-[#0A2647] border-slate-200/70'
                        },
                        { label: 'ยังไม่สอบถาม', value: stats.notAsked, icon: intentionConfig.not_asked.icon({ className: 'w-5 h-5' }), iconBg: 'bg-slate-100 text-slate-700 border-slate-200/70' },
                        { label: 'รอตอบกลับ', value: stats.pending, icon: intentionConfig.pending.icon({ className: 'w-5 h-5' }), iconBg: 'bg-amber-50 text-amber-700 border-amber-200/70' },
                        { label: 'ต่อสัญญา', value: stats.renew, icon: intentionConfig.renew.icon({ className: 'w-5 h-5' }), iconBg: 'bg-emerald-50 text-emerald-700 border-emerald-200/70' },
                        { label: 'ไม่ต่อสัญญา', value: stats.notRenew, icon: intentionConfig.not_renew.icon({ className: 'w-5 h-5' }), iconBg: 'bg-red-50 text-red-600 border-red-200/70' },
                    ].map(s => (
                        <div key={s.label} className="bg-white rounded-2xl p-5 shadow-xs border border-slate-200/80 flex items-center gap-4">
                            <div className={`w-11 h-11 rounded-xl border ${s.iconBg} flex items-center justify-center shrink-0`}>{s.icon}</div>
                            <div>
                                <p className="text-xs font-medium text-slate-500 mb-0.5">{s.label}</p>
                                <p className="text-2xl font-semibold text-[#0A2647] tabular-nums">{s.value} <span className="text-xs font-normal text-slate-500">รายการ</span></p>
                            </div>
                        </div>
                    ))}
                </div>

                {/* Header Filters */}
                <div className="grid gap-3 lg:grid-cols-[minmax(260px,420px)_1fr]">
                    <div className="flex flex-wrap items-center gap-2 bg-white rounded-2xl p-2.5 border border-slate-200/80 shadow-xs">
                        <span className="text-xs font-medium text-slate-600 px-2">แสดงสัญญาที่หมดภายใน:</span>
                        <select
                            className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-800 outline-none focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 cursor-pointer transition-colors"
                            value={monthsAhead}
                            onChange={e => setMonthsAhead(e.target.value)}
                        >
                            <option value="1">1 เดือน</option>
                            <option value="2">2 เดือน</option>
                            <option value="3">3 เดือน</option>
                            <option value="4">4 เดือน</option>
                            <option value="6">6 เดือน</option>
                            <option value="all">ทั้งหมด</option>
                        </select>
                    </div>

                    <div className="flex items-center gap-2.5 bg-white rounded-2xl p-2.5 border border-slate-200/80 shadow-xs">
                        <span className="text-xs font-medium text-slate-600 pl-2">ค้นหา</span>
                        <input
                            type="search"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            placeholder="ค้นหาห้องหรือชื่อผู้เช่า"
                            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-800 outline-none focus:border-[#0A2647]/40 focus:ring-2 focus:ring-[#0A2647]/25 transition-colors"
                        />
                    </div>
                </div>

                {/* Intention Filter */}
                <div className="flex flex-wrap gap-2 bg-white rounded-2xl p-2.5 border border-slate-200/80 shadow-xs">
                    {[
                        {
                            value: 'all' as const,
                            label: 'ทั้งหมด',
                            icon: (
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-4 h-4">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 0 0 2.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 0 0-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75 2.25 2.25 0 0 0-.1-.664m-5.8 0A2.251 2.251 0 0 1 13.5 2.25H15c1.03 0 1.9.693 2.166 1.638m-7.377 0A48.536 48.536 0 0 1 12 3m0 0c-1.135 0-2.098.845-2.192 1.976a48.414 48.414 0 0 0-.123 1.829V16.5A2.25 2.25 0 0 0 12 18.75h.75m-3-15h.008v.008H9.75v-.008Zm0 3h.008v.008H9.75V6.75Z" />
                                </svg>
                            )
                        },
                        { value: 'not_asked' as const, label: 'ยังไม่สอบถาม', icon: intentionConfig.not_asked.icon({ className: 'w-4 h-4' }) },
                        { value: 'pending' as const, label: 'รอตอบกลับ', icon: intentionConfig.pending.icon({ className: 'w-4 h-4' }) },
                        { value: 'renew' as const, label: 'ต่อสัญญาห้องเดิม', icon: intentionConfig.renew.icon({ className: 'w-4 h-4' }) },
                        { value: 'renew_no_room' as const, label: 'ต่อสัญญาไม่ระบุห้อง', icon: intentionConfig.renew_no_room.icon({ className: 'w-4 h-4' }) },
                        { value: 'not_renew' as const, label: 'ไม่ต่อสัญญา', icon: intentionConfig.not_renew.icon({ className: 'w-4 h-4' }) },
                    ].map(filter => {
                        const isActive = intentionFilter === filter.value;
                        return (
                            <button
                                key={filter.value}
                                type="button"
                                onClick={() => setIntentionFilter(filter.value)}
                                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors duration-150 cursor-pointer ${
                                    isActive
                                        ? 'bg-[#0A2647] text-white border-[#0A2647]'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                                }`}
                            >
                                {filter.icon}
                                <span>{filter.label}</span>
                            </button>
                        );
                    })}
                </div>

                {/* Main Content Area */}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-slate-500 px-1">มุมมอง:</span>
                        <button
                            type="button"
                            onClick={() => setViewMode('byMonth')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${viewMode === 'byMonth' ? 'bg-[#0A2647] text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}
                        >แยกเดือน</button>
                        <button
                            type="button"
                            onClick={() => setViewMode('byRoom')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${viewMode === 'byRoom' ? 'bg-[#0A2647] text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}
                        >เรียงตามห้อง</button>
                    </div>
                    <div className="text-xs font-medium text-slate-500 tabular-nums">แสดง {expiringContracts.length} รายการ</div>
                </div>

                {loading ? (
                    <div className="min-h-[40vh] flex items-center justify-center">
                        <div className="w-8 h-8 border-2 border-[#0A2647]/20 border-t-[#0A2647] rounded-full animate-spin" aria-label="กำลังโหลด"></div>
                    </div>
                ) : expiringContracts.length === 0 ? (
                    <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 p-16 text-center flex flex-col items-center">
                        <div className="w-12 h-12 bg-slate-100 border border-slate-200/70 rounded-xl flex items-center justify-center text-slate-400 mb-4">
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" />
                            </svg>
                        </div>
                        <p className="font-semibold text-base text-slate-800">ไม่มีสัญญาที่ใกล้หมดในช่วงนี้</p>
                        <p className="text-sm text-slate-500 mt-1">ลองเปลี่ยนช่วงเวลาค้นหาด้านบน เพื่อดูสัญญาในอนาคต</p>
                    </div>
                ) : (
                    viewMode === 'byRoom' ? (
                        <div className="space-y-3">
                            {expiringContracts.map((c, idx) => renderContractCard(c, idx + 1))}
                        </div>
                    ) : (
                        <div className="space-y-6">
                            {monthBuckets.map((b) => {
                                const [year, month] = b.key.split('-');
                                const monthLabel = new Date(Number(year), Number(month) - 1, 1).toLocaleString('th-TH', { year: 'numeric', month: 'short' });
                                return (
                                    <div key={b.key} className="space-y-3">
                                        <div className="flex items-center gap-2.5">
                                            <h2 className="text-base font-semibold text-slate-800">{monthLabel}</h2>
                                            <span className="text-xs text-slate-600 font-medium bg-white border border-slate-200 px-2.5 py-0.5 rounded-md tabular-nums">{b.items.length} รายการ</span>
                                        </div>
                                        <div className="flex flex-col gap-3">
                                            {b.items.map((c, idx) => renderContractCard(c, idx + 1))}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )
                )}
            </div>

            {/* Confirm Modal */}
            {confirmModal && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-sm shadow-lg border border-slate-200 overflow-hidden">
                        <div className="p-6 text-center">
                            <div className={`w-12 h-12 rounded-xl border mx-auto flex items-center justify-center mb-4 ${intentionConfig[confirmModal.intention].bg} ${intentionConfig[confirmModal.intention].color} ${intentionConfig[confirmModal.intention].border}`}>
                                {intentionConfig[confirmModal.intention].icon({ className: 'w-6 h-6' })}
                            </div>
                            <h2 className="text-base font-semibold text-[#0A2647] mb-1.5">ยืนยันการเปลี่ยนสถานะ</h2>
                            <p className="text-slate-500 text-sm leading-relaxed">
                                เปลี่ยนสถานะของ <span className="font-semibold text-slate-800">{confirmModal.tenantName}</span>
                                <br />
                                เป็น <span className={`font-semibold ${intentionConfig[confirmModal.intention].color}`}>&ldquo;{intentionConfig[confirmModal.intention].label}&rdquo;</span>
                            </p>
                        </div>
                        {confirmModal.intention === 'not_renew' && (
                            <div className="px-6 pb-4">
                                <label className="block text-left text-xs font-medium text-slate-700 mb-1.5">วันที่คาดว่าจะย้ายออก</label>
                                <input
                                    type="date"
                                    value={notRenewMoveOutDate}
                                    onChange={(e) => {
                                        setNotRenewMoveOutDate(e.target.value);
                                        setNotRenewDateError(null);
                                    }}
                                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-200"
                                    min="2000-01-01"
                                />
                                <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                                    วันที่ต้องไม่เกินวันที่สัญญาสิ้นสุด ({formatDateTH(getContractById(confirmModal.contractId)?.contract_end_date || getContractById(confirmModal.contractId)?.main_end_date || getContractById(confirmModal.contractId)?.move_end_date || '')})
                                </p>
                                {notRenewDateError && (
                                    <p className="mt-1.5 text-xs text-red-600 font-medium">{notRenewDateError}</p>
                                )}
                            </div>
                        )}
                        <div className="px-6 py-4 bg-slate-50/70 border-t border-slate-200/80 flex gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    setConfirmModal(null);
                                    setNotRenewDateError(null);
                                }}
                                className="flex-1 px-4 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                                ยกเลิก
                            </button>
                            <button
                                type="button"
                                onClick={async () => {
                                    if (!confirmModal) return;
                                    // For renew actions, navigate to the creation flow but
                                    // do NOT change the intention here — the status should
                                    // be updated only after a new contract is created.
                                    if (confirmModal.intention === 'renew') {
                                        const cid = confirmModal.contractId;
                                        const existing = getIntention(cid);
                                        if (existing && existing.intention === 'renew_no_room') {
                                            await deleteRenewalWaitlists(cid);
                                        }
                                        setConfirmModal(null);
                                        router.push(`/bookings?renewContractId=${cid}`);
                                        return;
                                    }
                                    if (confirmModal.intention === 'renew_no_room') {
                                        const tenant = confirmModal.tenantName;
                                        const cid = confirmModal.contractId;
                                        const existing = getIntention(cid);
                                        if (existing && existing.intention === 'renew') {
                                            await deleteRenewalChildContracts(cid);
                                        }
                                        setConfirmModal(null);
                                        router.push(`/waitlists?quickAction=newWaitlist&tenantName=${encodeURIComponent(tenant)}&contractId=${cid}`);
                                        return;
                                    }

                                    if (confirmModal.intention === 'not_renew') {
                                        const contract = getContractById(confirmModal.contractId);
                                        const maxDate = contract?.contract_end_date || contract?.main_end_date || contract?.move_end_date || '';
                                        if (!notRenewMoveOutDate) {
                                            setNotRenewDateError('กรุณาระบุวันที่คาดว่าจะย้ายออก');
                                            return;
                                        }
                                        if (!isMoveOutDateValid(notRenewMoveOutDate, maxDate)) {
                                            setNotRenewDateError('วันที่ต้องไม่เกินวันที่สัญญาสิ้นสุด');
                                            return;
                                        }
                                        upsertIntention(confirmModal.contractId, confirmModal.roomId, confirmModal.tenantName, confirmModal.intention, undefined, notRenewMoveOutDate);
                                        return;
                                    }

                                    // Other intentions: upsert immediately
                                    upsertIntention(confirmModal.contractId, confirmModal.roomId, confirmModal.tenantName, confirmModal.intention);
                                }}
                                className={`flex-1 px-4 py-2.5 text-xs font-medium text-white rounded-lg transition-colors cursor-pointer ${confirmModal.intention === 'renew' ? 'bg-emerald-600 hover:bg-emerald-700' :
                                    confirmModal.intention === 'renew_no_room' ? 'bg-sky-600 hover:bg-sky-700' :
                                        confirmModal.intention === 'not_renew' ? 'bg-red-600 hover:bg-red-700' :
                                            'bg-amber-600 hover:bg-amber-700'
                                    }`}
                            >
                                ยืนยัน
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Note Modal */}
            {noteModal && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-md shadow-lg border border-slate-200 overflow-hidden">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <div>
                                <h2 className="text-base font-semibold text-[#0A2647]">เพิ่มหมายเหตุ</h2>
                                <p className="text-xs text-slate-500 mt-0.5">{noteModal.tenantName}</p>
                            </div>
                            <button
                                onClick={() => setNoteModal(null)}
                                aria-label="ปิดหน้าต่าง"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                        <div className="p-6 space-y-5">
                            <textarea
                                rows={4}
                                className="w-full bg-white border border-slate-200 rounded-lg p-3.5 text-sm text-slate-800 focus:ring-2 focus:ring-[#0A2647]/25 focus:border-[#0A2647]/40 outline-none transition-colors resize-none"
                                placeholder="เช่น ลูกบ้านบอกว่าจะตัดสินใจอีกครั้งปลายเดือน"
                                value={noteInput}
                                onChange={e => setNoteInput(e.target.value)}
                            />
                            <div className="flex gap-3">
                                <button
                                    type="button"
                                    onClick={() => setNoteModal(null)}
                                    className="flex-1 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                                >ยกเลิก</button>
                                <button
                                    type="button"
                                    onClick={handleSaveNote}
                                    className="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-[#0A2647] rounded-lg hover:bg-[#133863] transition-colors cursor-pointer"
                                >บันทึกหมายเหตุ</button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit Move Out Date Modal */}
            {editMoveOutDateModal && (
                <div className="fixed inset-0 bg-slate-950/40 flex items-center justify-center p-4 z-50 backdrop-blur-xs">
                    <div className="bg-white rounded-2xl w-full max-w-md shadow-lg border border-slate-200 overflow-hidden">
                        <div className="px-6 py-4 border-b border-slate-200/80 flex justify-between items-center bg-slate-50/70">
                            <div>
                                <h2 className="text-base font-semibold text-[#0A2647]">แก้ไขวันที่ย้ายออก</h2>
                                <p className="text-xs text-slate-500 mt-0.5">วันที่ออกจากห้อง</p>
                            </div>
                            <button
                                onClick={() => {
                                    setEditMoveOutDateModal(null);
                                    setEditMoveOutDate('');
                                    setEditMoveOutDateError(null);
                                }}
                                aria-label="ปิดหน้าต่าง"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                        <div className="p-6 space-y-5">
                            <div>
                                <label className="block text-xs font-medium text-slate-700 mb-1.5">วันที่คาดว่าจะย้ายออก</label>
                                <input
                                    type="date"
                                    value={editMoveOutDate}
                                    onChange={(e) => {
                                        setEditMoveOutDate(e.target.value);
                                        setEditMoveOutDateError(null);
                                    }}
                                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-200"
                                    min="2000-01-01"
                                />
                                <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
                                    วันที่ต้องไม่เกินวันที่สัญญาสิ้นสุด ({formatDateTH(editMoveOutDateModal.maxDate)})
                                </p>
                                {editMoveOutDateError && (
                                    <p className="mt-1.5 text-xs text-red-600 font-medium">{editMoveOutDateError}</p>
                                )}
                            </div>
                            <div className="flex gap-3">
                                <button
                                    type="button"
                                    onClick={() => {
                                        setEditMoveOutDateModal(null);
                                        setEditMoveOutDate('');
                                        setEditMoveOutDateError(null);
                                    }}
                                    className="flex-1 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                                >ยกเลิก</button>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (!editMoveOutDate) {
                                            setEditMoveOutDateError('กรุณาระบุวันที่');
                                            return;
                                        }
                                        const maxDate = editMoveOutDateModal?.maxDate || '';
                                        if (!isMoveOutDateValid(editMoveOutDate, maxDate)) {
                                            setEditMoveOutDateError('วันที่ต้องไม่เกินวันที่สัญญาสิ้นสุด');
                                            return;
                                        }
                                        handleSaveMoveOutDate();
                                    }}
                                    className="flex-1 px-4 py-2.5 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors cursor-pointer"
                                >บันทึกวันที่</button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}