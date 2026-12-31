
import React, { useState, useEffect, useRef} from 'react';
import { ImagePlaceholder } from './ImagePlaceholder';
import { showToast } from '../hooks/toast';
import { Product, User } from '../types';
import { PRODUCT_CATEGORIES } from '../constants';
import { merchantTaxClass, type MerchantTaxClass } from '../constants';
import { merchantService } from '../services/merchantService';
import { Plus, Search, Edit2, Trash2, X, Upload, Package, Calendar } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

export const MerchantListings: React.FC = () => {
  const [listings, setListings] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    price: '',
    cogs: '',
    category: PRODUCT_CATEGORIES[0],
    type: 'PRODUCT' as 'PRODUCT' | 'SERVICE',
    // Sales tax treatment. Empty means "let the server pick from the category",
    // which is right more often than a blanket standard rate and is what an
    // untouched form should do.
    taxClass: merchantTaxClass(PRODUCT_CATEGORIES[0]),
    imageUrl: '',
    sku: '',
    // Counting is on for a new product, because selling something you do not have
    // is the mistake worth preventing. Made-to-order sellers switch it off.
    countStock: true,
    stock: '',
  });

  useEffect(() => {
    fetchListings();
  }, []);

  const fetchListings = async () => {
    try {
      const data = await merchantService.getListings();
      setListings(data);
      setLoadFailed(false);
    } catch (err) {
      // A failed read rendered as "No matching listings found" -- a merchant
      // with a shop full of products told they had none.
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingImage, setUploadingImage] = useState(false);

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Mirror the server's cap so the merchant hears about it before the upload.
    if (file.size > 5 * 1024 * 1024) {
      showToast('That image is over 5 MB. Please choose a smaller one.', 'error');
      e.target.value = '';
      return;
    }
    setUploadingImage(true);
    try {
      const { url } = await merchantService.uploadProductImage(file);
      setFormData(prev => ({ ...prev, imageUrl: url }));
    } catch (err: any) {
      showToast(err?.message || 'That image could not be uploaded.', 'error');
    } finally {
      setUploadingImage(false);
      e.target.value = '';
    }
  };

  /**
   * Clear the dialog's state.
   *
   * Neither way out of this dialog cleared `formData`, and "New Listing" only
   * set `isAdding`. So a merchant who edited a listing, closed it, then went to
   * add their next product got the create form pre-filled with the previous
   * listing -- same name, category, tax class and both prices -- and publishing
   * it without clearing every field produced a duplicate of the item they had
   * just been looking at.
   *
   * One function, called from every exit and every entry, so a dismissal path
   * added later cannot forget a field the way these two did.
   */
  const resetForm = () => {
    setEditingId(null);
    setFormData({ name: '', description: '', price: '', cogs: '', category: PRODUCT_CATEGORIES[0], type: 'PRODUCT' as const, taxClass: merchantTaxClass(PRODUCT_CATEGORIES[0]), imageUrl: '', sku: '', countStock: true, stock: '' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { countStock, stock, ...rest } = formData;
      const counts = !editingId && formData.type === 'PRODUCT' && countStock;
      const payload = {
        ...rest,
        ...(counts ? { stockQuantity: parseInt(stock, 10) } : {}),
        price: parseFloat(formData.price),
        cogs: parseFloat(formData.cogs),
      };
      if (editingId) {
        await merchantService.updateListing(editingId, payload);
      } else {
        await merchantService.createListing(payload);
      }
      setIsAdding(false);
      resetForm();
      fetchListings();
    } catch (err: any) {
      // Was console.error alone: on a failed save the modal simply stayed open
      // with the merchant's data in it, nothing published, and no message. The
      // only signal was that the dialog did not close. This file already uses
      // showToast for image-upload errors, so the omission was inconsistent.
      showToast(err?.message || 'That listing could not be saved. Please try again.', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to deactivate this listing?')) return;
    try {
      await merchantService.deleteListing(id);
      fetchListings();
    } catch (err: any) {
      showToast(err?.message || 'That listing could not be deactivated. Please try again.', 'error');
    }
  };


  const filteredListings = listings.filter(l => 
    l.name.toLowerCase().includes(search.toLowerCase()) &&
    (filter === 'ALL' || l.type === filter)
  );

  if (loading) return <div className="animate-pulse space-y-4">{[1,2,3].map(i => <div key={i} className="h-24 bg-slate-100 rounded-3xl" />)}</div>;

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <h3 className="text-3xl font-black italic uppercase tracking-tighter">Marketplace Assets</h3>
          <p className="text-slate-400 text-xs font-medium mt-1">Manage your {listings.length} active listings and verify their integrity.</p>
        </div>
        <div className="flex gap-4 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input aria-label="Search your listings" 
              type="text" placeholder="Search listings..." 
              value={search} onChange={e => setSearch(e.target.value)}
              className="w-full pl-12 pr-4 py-4 bg-white border border-slate-100 rounded-2xl text-base font-bold outline-none focus:ring-4 focus:ring-[#7851A9]/10 transition-all"
            />
          </div>
          <button 
            onClick={() => { resetForm(); setIsAdding(true); }}
            className="bg-black text-white px-8 py-4 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] shadow-xl transition-all flex items-center gap-2"
          >
            <Plus size={16} /> New Listing
          </button>
        </div>
      </div>

      <div className="flex gap-4 overflow-x-auto pb-2">
        {['ALL', 'PRODUCT', 'SERVICE'].map(t => (
          <button 
            key={t} onClick={() => setFilter(t)}
            className={`px-6 py-2 rounded-full text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap ${filter === t ? 'bg-black text-white' : 'bg-white text-slate-400 border border-slate-100 hover:border-slate-300'}`}
          >
            {t}S
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4">
        {filteredListings.length === 0 ? (
          <div className="py-24 text-center border-2 border-dashed border-slate-100 rounded-[4rem]">
            <p className={loadFailed ? 'text-red-700 font-bold' : 'text-slate-400 font-bold italic'}>
              {loadFailed
                ? 'Your listings could not be loaded — this is not a count of your products.'
                : 'No matching listings found.'}
            </p>
          </div>
        ) : (
          filteredListings.map(l => (
            <div key={l.id} className="bg-white p-4 sm:p-6 rounded-[2rem] sm:rounded-[2.5rem] border border-slate-100 hover:shadow-xl transition-all flex items-center gap-4 sm:gap-6 group">
              {l.imageUrl
                ? <img src={l.imageUrl} className="w-16 h-16 rounded-2xl object-cover shadow-sm" alt={l.name} />
                : <ImagePlaceholder label={l.name} className="w-16 h-16 rounded-2xl" compact />}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h4 className="text-lg font-black truncate uppercase italic tracking-tighter">{l.name}</h4>
                  <span className={`px-2 py-0.5 rounded text-[7px] font-black uppercase tracking-widest ${l.type === 'PRODUCT' ? 'bg-blue-50 text-blue-600' : 'bg-amber-50 text-amber-600'}`}>
                    {l.type}
                  </span>
                </div>
                <p className="text-[10px] font-black text-[#7851A9] uppercase mt-1">{l.category}</p>
              </div>
              <div className="hidden md:block text-right px-8 border-x border-slate-50">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Pricing</p>
                {/* Number() first: a Decimal arriving as a string used to throw
                    here and take the whole portal down with it. */}
                <p className="text-sm font-black italic">${Number(l.price ?? 0).toFixed(2)}</p>
                <p className="text-[10px] font-medium text-slate-400">COGS: ${Number(l.cogs ?? 0).toFixed(2)}</p>
                {l.trackStock && (
                  <p className={`text-xs font-bold ${l.stockQuantity === 0 ? 'text-red-700' : 'text-slate-600'}`}>{l.stockQuantity === 0 ? 'Sold out' : `${l.stockQuantity} in stock`}</p>
                )}
              </div>
              <div className="flex gap-2">
                <button 
                  aria-label={`Edit ${l.name}`}
                  onClick={() => {
                    setEditingId(l.id);
                    setFormData({
                      name: l.name,
                      description: l.description || '',
                      price: l.price.toString(),
                      cogs: l.cogs.toString(),
                      category: l.category,
                      type: l.type,
                      // Shows what the listing is actually rated at, so editing
                      // a product is how an existing one gets corrected.
                      taxClass: ((l as any).taxClass === 'GROCERY' ? 'GROCERY' : 'STANDARD') as MerchantTaxClass,
                      imageUrl: l.imageUrl || '',
                      sku: l.sku || '',
                      countStock: !!l.trackStock,
                      stock: String(l.stockQuantity ?? ''),
                    });
                    setIsAdding(true);
                  }}
                  className="p-3 bg-slate-50 text-slate-400 rounded-xl hover:bg-black hover:text-white transition-all"
                >
                  <Edit2 size={16} />
                </button>
                <button 
                  aria-label={`Delete ${l.name}`}
                  onClick={() => handleDelete(l.id)}
                  className="p-3 bg-red-50 text-red-500 rounded-xl hover:bg-red-500 hover:text-white transition-all"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <AnimatePresence>
        {isAdding && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-0 sm:p-6 bg-black/80 backdrop-blur-md">
            <motion.form 
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              onSubmit={handleSubmit} 
              className="bg-white w-full max-w-2xl rounded-none sm:rounded-[4rem] p-6 sm:p-12 md:p-16 space-y-6 sm:space-y-8 shadow-2xl border border-[#CA9CE1]/20 overflow-y-auto max-h-screen sm:max-h-[90vh]"
            >
              <header className="flex justify-between items-start">
                 <div>
                    <h3 className="text-3xl font-black italic uppercase tracking-tighter">{editingId ? 'Edit listing.' : 'New listing.'}</h3>
                    <p className="text-slate-400 text-xs font-medium">Listed prices are compared with the median for their category; outliers are flagged for review.</p>
                 </div>
                 <button type="button" aria-label="Close without saving" onClick={() => { setIsAdding(false); resetForm(); }} className="text-slate-300 hover:text-black transition-colors">
                    <X size={24} />
                 </button>
              </header>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6">
                 <div className="space-y-2">
                    <label htmlFor="merchantli-product-name" className="text-[10px] font-black text-slate-400 uppercase ml-2">Product Name</label>
                    <input id="merchantli-product-name" 
                      required value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})}
                      className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                      placeholder="e.g. Artisanal Espresso"
                    />
                 </div>
                 <div className="space-y-2">
                    <label htmlFor="merchantli-market-taxonomy" className="text-[10px] font-black text-slate-400 uppercase ml-2">Category</label>
                    <select id="merchantli-market-taxonomy" 
                      value={formData.category} 
                      onChange={e => setFormData({
                        ...formData,
                        category: e.target.value,
                        // The rate follows the category, visibly. Leaving a stale
                        // 7% sitting under "Groceries & Staples" is how a farm
                        // stand ends up over-charging without ever seeing why.
                        taxClass: merchantTaxClass(e.target.value),
                      })}
                      className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                    >
                       {PRODUCT_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                 </div>
                 <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase ml-2">Is this a product or a service?</label>
                    <div className="flex bg-slate-50 p-1 rounded-2xl border border-slate-100">
                      <button 
                        type="button" onClick={() => setFormData({...formData, type: 'PRODUCT'})}
                        className={`flex-1 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 ${formData.type === 'PRODUCT' ? 'bg-white text-black shadow-sm' : 'text-slate-400'}`}
                      >
                        <Package size={14} /> Product
                      </button>
                      <button 
                        type="button" onClick={() => setFormData({...formData, type: 'SERVICE'})}
                        className={`flex-1 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all flex items-center justify-center gap-2 ${formData.type === 'SERVICE' ? 'bg-white text-black shadow-sm' : 'text-slate-400'}`}
                      >
                        <Calendar size={14} /> Service
                      </button>
                    </div>
                 </div>
                 <div className="space-y-2">
                    <label htmlFor="merchantli-tax-class" className="text-[10px] font-black text-slate-400 uppercase ml-2">Sales tax</label>
                    <select id="merchantli-tax-class"
                      value={formData.taxClass}
                      onChange={e => setFormData({...formData, taxClass: e.target.value as MerchantTaxClass})}
                      className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                    >
                       <option value="STANDARD">Non-grocery — 7%</option>
                       <option value="GROCERY">Grocery — 5%</option>
                    </select>
                    <p className="text-[10px] font-bold text-slate-400 ml-2 leading-snug">
                      Set from the category you chose. Groceries &amp; Staples is the
                      grocery rate; everything else is 7%. Change it here if this
                      particular item is different — prepared and hot food is 7% even
                      though it is food, and pet food is 7% because the reduced rate is
                      for food people eat.
                    </p>
                 </div>
                 <div className="space-y-2">
                    <label htmlFor="merchantli-msrp" className="text-[10px] font-black text-slate-400 uppercase ml-2">Your normal price ($)</label>
                    <input id="merchantli-msrp" 
                      type="number" step="0.01" inputMode="decimal" required value={formData.price} onChange={e => setFormData({...formData, price: e.target.value})}
                      className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                      placeholder="0.00"
                    />
                 </div>
                 <div className="space-y-2">
                    <label htmlFor="merchantli-cost-of-goods-cogs" className="text-[10px] font-black text-slate-400 uppercase ml-2">What it costs you ($)</label>
                    <input id="merchantli-cost-of-goods-cogs" 
                      type="number" step="0.01" inputMode="decimal" required value={formData.cogs} onChange={e => setFormData({...formData, cogs: e.target.value})}
                      className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                      placeholder="0.00"
                    />
                 </div>
                 {formData.type === 'PRODUCT' && (
                   <div className="space-y-2">
                      <label htmlFor="merchantli-stock" className="text-[10px] font-black text-slate-400 uppercase ml-2">How many do you have?</label>
                      {editingId ? (
                        <p className="p-5 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-medium text-slate-600">
                          {formData.countStock ? `${formData.stock} available now.` : 'Not counted.'} Change this on the Inventory screen.
                        </p>
                      ) : (
                        <>
                          <input id="merchantli-stock"
                            type="number" min="0" step="1" inputMode="numeric"
                            required={formData.countStock} disabled={!formData.countStock}
                            value={formData.countStock ? formData.stock : ''} onChange={e => setFormData({...formData, stock: e.target.value})}
                            className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none disabled:opacity-40"
                            placeholder={formData.countStock ? '0' : 'No limit'}
                          />
                          <label className="flex items-center gap-2 ml-2 text-xs font-medium text-slate-600">
                            <input type="checkbox" checked={!formData.countStock} onChange={e => setFormData({...formData, countStock: !e.target.checked})} className="w-4 h-4 accent-[#7851A9]" />
                            I make these to order, so there is no limit
                          </label>
                        </>
                      )}
                   </div>
                 )}
                 {formData.type === 'PRODUCT' && (
                   <div className="space-y-2">
                      <label htmlFor="merchantli-sku" className="text-[10px] font-black text-slate-400 uppercase ml-2">Item code or SKU (optional)</label>
                      <input id="merchantli-sku" maxLength={100}
                        value={formData.sku} onChange={e => setFormData({...formData, sku: e.target.value})}
                        className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                        placeholder="e.g. QUILT-01"
                      />
                   </div>
                 )}
                 <div className="space-y-2">
                    <label className="text-[10px] font-black text-slate-400 uppercase ml-2">Photo</label>
                    <div className="relative group">
                      {/* Real upload to our own storage. A merchant-hosted link
                          would break the day they move or delete the file, and we
                          would be showing a blank frame for a product that has a
                          photo. The server validates by magic bytes, so renaming a
                          PDF to .jpg will be refused. */}
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={handleImageFile}
                      />
                      <div className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl flex flex-wrap items-center gap-4">
                        {formData.imageUrl ? (
                          <img src={formData.imageUrl} alt="" className="w-12 h-12 rounded-xl object-cover" />
                        ) : (
                          <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center">
                            <Upload size={16} className="text-slate-300" />
                          </div>
                        )}
                        <div className="flex-1 min-w-[9rem]">
                          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                            {uploadingImage
                              ? 'Uploading…'
                              : formData.imageUrl
                                ? 'Photo attached'
                                : 'No photo yet'}
                          </p>
                          <p className="text-[10px] font-medium text-slate-400">
                            JPEG, PNG, WebP or GIF, up to 5 MB
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={uploadingImage}
                          onClick={() => fileInputRef.current?.click()}
                          className="px-4 py-2 bg-black text-white rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-40"
                        >
                          {formData.imageUrl ? 'Replace' : 'Choose photo'}
                        </button>
                        {formData.imageUrl && !uploadingImage && (
                          <button
                            type="button"
                            onClick={() => setFormData({ ...formData, imageUrl: '' })}
                            className="px-3 py-2 text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-black"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                 </div>
              </div>

              <div className="space-y-2">
                 <label htmlFor="merchantli-listing-narrative" className="text-[10px] font-black text-slate-400 uppercase ml-2">Description</label>
                 <textarea id="merchantli-listing-narrative" 
                  required value={formData.description} onChange={e => setFormData({...formData, description: e.target.value})}
                  rows={3} 
                  className="w-full p-4 sm:p-6 bg-slate-50 border border-slate-100 rounded-[2rem] font-medium outline-none text-base" 
                  placeholder="Tell a neighbour what this is and why they would want it..."
                 />
              </div>

              <button 
                type="submit" 
                className="w-full bg-black text-white py-6 rounded-3xl text-[10px] font-black uppercase tracking-widest shadow-xl hover:bg-[#7851A9] transition-all"
              >
                {editingId ? 'Update Asset Node' : 'Deploy Asset Listing'}
              </button>
            </motion.form>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
