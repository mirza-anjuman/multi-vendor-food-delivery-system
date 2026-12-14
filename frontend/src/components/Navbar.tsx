import NotificationPopover from '@/components/NotificationPopover';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/contexts/AuthContext';
import { useCart } from '@/contexts/CartContext';
import { useConfirm } from '@/contexts/ConfirmContext';
import { toast } from '@/lib/toast';
import authService from '@/services/authService';
import userService from '@/services/userService';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarDays,
  ChevronDown,
  ClipboardList,
  Heart,
  HelpCircle,
  LogOut,
  MapPin,
  Menu,
  Package,
  Settings,
  ShoppingBag,
  Store,
  User,
  Users,
  X,
} from 'lucide-react';
import React, { memo, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Link } from '@/components/ui/Link';

interface NavItem {
  name: string;
  path: string;
}

const Navbar: React.FC = memo(() => {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [isScrolled, setIsScrolled] = useState<boolean>(false);
  const [profileImage, setProfileImage] = useState<string | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isAuthenticated, logout: logoutContext } = useAuth();
  const { itemCount } = useCart();
  const confirm = useConfirm();

  const isVendor = user?.role === 'vendor';
  const isAdmin = user?.role === 'admin' || user?.role === 'support';
  const isDriver = user?.role === 'driver';
  const settingsPath = isVendor
    ? '/vendor/settings'
    : isAdmin
      ? '/admin/settings'
      : isDriver
        ? '/rider/profile'
        : '/profile?tab=security';
  const dashboardPath = isVendor
    ? '/vendor'
    : isAdmin
      ? '/admin'
      : isDriver
        ? '/rider'
        : '/profile';

  const API_BASE_URL =
    import.meta.env?.VITE_API_BASE_URL || 'http://localhost:2002';

  const getImageUrl = (imagePath?: string) => {
    if (!imagePath) return undefined;
    if (/^https?:\/\//i.test(imagePath)) return imagePath;
    return `${API_BASE_URL}${imagePath}`;
  };

  useEffect(() => {
    const fetchProfileImage = async () => {
      if (!isAuthenticated) return;
      const res = await userService.getProfile();
      if (res.success && res.data?.user?.profileImage) {
        setProfileImage(res.data.user.profileImage);
      }
    };
    void fetchProfileImage();
  }, [isAuthenticated]);

  const navLinks: NavItem[] = [
    { name: 'Home', path: '/' },
    { name: 'Menu', path: '/menu' },
    { name: 'Restaurants', path: '/restaurants' },
  ];

  // Handle scroll effect
  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 20);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Close mobile menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        isOpen &&
        mobileMenuRef.current &&
        !mobileMenuRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  // Lock body scroll when mobile menu is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  const isActiveLink = (path: string) => location.pathname === path;

  const handleLogout = async () => {
    const ok = await confirm({
      title: 'Log out',
      description: 'Are you sure you want to log out?',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await authService.logout();
      logoutContext();
      toast.success('Success', {
        description: 'Logged out successfully',
      });
      navigate('/login');
    } catch {
      toast.error('Error', {
        description: 'Failed to logout. Please try again.',
      });
    }
  };

  const getUserInitials = () => {
    if (!user) return 'U';
    const firstNameInitial = user.firstName?.charAt(0) || '';
    const lastNameInitial = user.lastName?.charAt(0) || '';

    if (!firstNameInitial && !lastNameInitial) return 'U';

    return `${firstNameInitial}${lastNameInitial}`.toUpperCase();
  };

  return (
    <motion.nav
      initial={{ y: -100 }}
      animate={{ y: 0 }}
      transition={{ duration: 0.5, ease: 'easeOut' }}
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        isScrolled ? 'bg-white/80 backdrop-blur-lg shadow-lg' : 'bg-transparent'
      }`}
      onKeyDown={handleKeyDown}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-20">
          {/* Logo */}
          <Link to="/" className="flex items-center gap-3 group">
            <div className="relative">
              <div className="absolute inset-0 bg-gradient-to-r from-brand-500 to-red-500 rounded-xl blur-lg opacity-50 group-hover:opacity-70 transition-opacity" />
              <div className="relative bg-gradient-to-r from-brand-500 to-red-500 p-2 rounded-xl">
                <img
                  src="/logo.svg"
                  alt=""
                  className="h-6 w-6 brightness-0 invert"
                  aria-hidden="true"
                />
              </div>
            </div>
            <span className="text-2xl font-bold bg-gradient-to-r from-gray-800 to-gray-600 bg-clip-text text-transparent">
              Food Rush
            </span>
          </Link>

          {/* Desktop Navigation */}
          <div className="hidden lg:flex items-center gap-1">
            {navLinks.map((link) => (
              <Link
                key={link.name}
                to={link.path}
                className={`relative px-4 py-2 rounded-full text-sm font-medium transition-all duration-200 ${
                  isActiveLink(link.path)
                    ? 'text-brand-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {link.name}
                {isActiveLink(link.path) && (
                  <motion.div
                    layoutId="activeNav"
                    className="absolute inset-0 bg-brand-100 rounded-full -z-10"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  />
                )}
              </Link>
            ))}
          </div>

          {/* Desktop Right Section */}
          <div className="hidden lg:flex items-center gap-3">
            {/* Location Selector */}
            <button
              type="button"
              onClick={() => navigate('/restaurants')}
              title="Browse restaurants in Sylhet"
              className="flex items-center gap-2 px-4 py-2 text-sm text-gray-600 hover:text-gray-900 transition-colors rounded-full hover:bg-gray-100"
            >
              <MapPin className="w-4 h-4 text-brand-500" />
              <span>Sylhet</span>
            </button>

            {/* Notifications */}
            {isAuthenticated && <NotificationPopover />}

            {/* Cart – hidden for vendor/admin/driver users */}
            {!isVendor && !isAdmin && !isDriver && (
              <Link
                to="/cart"
                aria-label="Shopping cart"
                className="relative p-2 text-gray-600 hover:text-gray-900 transition-colors rounded-full hover:bg-gray-100"
              >
                <ShoppingBag className="w-5 h-5" />
                {itemCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-5 h-5 bg-gradient-to-r from-brand-500 to-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">
                    {itemCount > 9 ? '9+' : itemCount}
                  </span>
                )}
              </Link>
            )}

            {/* Auth Section - Show user profile if logged in, otherwise show login/register */}
            {isAuthenticated && user && user.firstName && user.lastName ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="flex items-center gap-2 px-3 py-2 rounded-full hover:bg-gray-100 transition-colors">
                    {profileImage ? (
                      <img
                        src={getImageUrl(profileImage)}
                        alt="Profile"
                        crossOrigin="anonymous"
                        className="w-8 h-8 rounded-full object-cover"
                      />
                    ) : (
                      <div className="w-8 h-8 bg-gradient-to-r from-brand-500 to-red-500 rounded-full flex items-center justify-center text-white text-sm font-semibold">
                        {getUserInitials()}
                      </div>
                    )}
                    <div className="text-left hidden xl:block">
                      <p className="text-sm font-medium text-gray-900">
                        {user.firstName} {user.lastName}
                      </p>
                      <p className="text-xs text-gray-500 capitalize">
                        {user.role}
                      </p>
                    </div>
                    <ChevronDown className="w-4 h-4 text-gray-500" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-56 bg-white border border-gray-200 shadow-xl rounded-xl p-1"
                >
                  <DropdownMenuLabel className="px-3 py-2">
                    <div>
                      <p className="font-medium text-gray-900">
                        {user.firstName} {user.lastName}
                      </p>
                      <p className="text-xs text-gray-500 font-normal">
                        {user.email}
                      </p>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator className="bg-gray-100" />
                  {isVendor ? (
                    <>
                      <DropdownMenuItem
                        onClick={() => navigate('/vendor')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <Store className="mr-2 h-4 w-4" />
                        <span>Dashboard</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/vendor/restaurants')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <Package className="mr-2 h-4 w-4" />
                        <span>My Restaurants</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/vendor/orders')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <ClipboardList className="mr-2 h-4 w-4" />
                        <span>Vendor Orders</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/vendor/reservations')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <CalendarDays className="mr-2 h-4 w-4" />
                        <span>Vendor Reservations</span>
                      </DropdownMenuItem>
                    </>
                  ) : isAdmin || isDriver ? (
                    <DropdownMenuItem
                      onClick={() => navigate(dashboardPath)}
                      className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                    >
                      <Store className="mr-2 h-4 w-4" />
                      <span>Go to Dashboard</span>
                    </DropdownMenuItem>
                  ) : (
                    <>
                      <DropdownMenuItem
                        onClick={() => navigate('/profile')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <User className="mr-2 h-4 w-4" />
                        <span>Profile</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/orders')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <Package className="mr-2 h-4 w-4" />
                        <span>Orders</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/group')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <Users className="mr-2 h-4 w-4" />
                        <span>Order Together</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/reservations')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <CalendarDays className="mr-2 h-4 w-4" />
                        <span>My Reservations</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/favorites')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <Heart className="mr-2 h-4 w-4" />
                        <span>Favorites</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => navigate('/support')}
                        className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                      >
                        <HelpCircle className="mr-2 h-4 w-4" />
                        <span>Help & Support</span>
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuItem
                    onClick={() => navigate(settingsPath)}
                    className="px-3 py-2 rounded-lg cursor-pointer hover:bg-brand-50 focus:bg-brand-50 focus:text-brand-700"
                  >
                    <Settings className="mr-2 h-4 w-4" />
                    <span>Settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="bg-gray-100" />
                  <DropdownMenuItem
                    onClick={handleLogout}
                    className="px-3 py-2 rounded-lg cursor-pointer text-red-600 hover:bg-red-50 focus:bg-red-50 focus:text-red-700"
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>Log out</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <>
                {!isAuthenticated && (
                  <Link
                    to="/vendor/register"
                    className="hidden xl:flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-gray-600 hover:text-brand-500 transition-colors rounded-full hover:bg-brand-50"
                  >
                    <Store className="w-4 h-4" />
                    Sell on Food Rush
                  </Link>
                )}
                <Link
                  to="/login"
                  className="px-4 py-2 text-sm font-medium text-gray-700 hover:text-brand-600 transition-colors"
                >
                  Log in
                </Link>
                <Button asChild className="bg-gradient-to-r from-brand-500 to-red-500 hover:from-brand-600 hover:to-red-600 text-white px-6 py-2 rounded-full font-medium shadow-lg shadow-brand-500/25 hover:shadow-brand-500/40 transition-all duration-300 hover:-translate-y-0.5">
                  <Link to="/register">Sign up</Link>
                </Button>
              </>
            )}
          </div>

          {/* Mobile Menu Button */}
          <div className="lg:hidden flex items-center gap-3">
            {/* Mobile Cart – hidden for vendors/admins/drivers */}
            {!isVendor && !isAdmin && !isDriver && (
              <Link to="/cart" aria-label="Shopping cart" className="relative p-2 text-gray-600">
                <ShoppingBag className="w-5 h-5" />
                {itemCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-5 h-5 bg-gradient-to-r from-brand-500 to-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">
                    {itemCount > 9 ? '9+' : itemCount}
                  </span>
                )}
              </Link>
            )}

            <button
              onClick={() => setIsOpen(!isOpen)}
              className="p-2 rounded-xl text-gray-700 hover:bg-gray-100 transition-colors"
              aria-expanded={isOpen}
              aria-controls="mobile-menu"
              aria-label={isOpen ? 'Close menu' : 'Open menu'}
            >
              {isOpen ? (
                <X className="h-6 w-6" aria-hidden="true" />
              ) : (
                <Menu className="h-6 w-6" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Navigation */}
      <AnimatePresence>
        {isOpen && (
          <>
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/20 backdrop-blur-sm lg:hidden"
              onClick={() => setIsOpen(false)}
            />

            {/* Menu Panel */}
            <motion.div
              id="mobile-menu"
              ref={mobileMenuRef}
              initial={{ opacity: 0, x: '100%' }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed top-0 right-0 bottom-0 w-[80%] max-w-sm bg-white shadow-2xl lg:hidden overflow-y-auto"
            >
              {/* Menu Header */}
              <div className="flex items-center justify-between p-6 border-b border-gray-100">
                <Link
                  to="/"
                  className="flex items-center gap-2"
                  onClick={() => setIsOpen(false)}
                >
                  <div className="bg-gradient-to-r from-brand-500 to-red-500 p-2 rounded-xl">
                    <img
                      src="/logo.svg"
                      alt=""
                      className="h-5 w-5 brightness-0 invert"
                    />
                  </div>
                  <span className="text-xl font-bold text-gray-800">
                    Food Rush
                  </span>
                </Link>
                <button
                  onClick={() => setIsOpen(false)}
                  aria-label="Close menu"
                  className="p-2 rounded-xl text-gray-500 hover:bg-gray-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Menu Content */}
              <div className="p-6">
                {/* Location */}
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    navigate('/restaurants');
                  }}
                  className="w-full flex items-center gap-3 p-4 mb-6 bg-brand-50 rounded-2xl text-left"
                >
                  <div className="p-2 bg-brand-100 rounded-xl">
                    <MapPin className="w-5 h-5 text-brand-500" />
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">Deliver to</p>
                    <p className="font-semibold text-gray-800">
                      Sylhet, Bangladesh
                    </p>
                  </div>
                </button>

                {/* Nav Links */}
                <nav className="space-y-1 mb-8">
                  {navLinks.map((link, index) => (
                    <motion.div
                      key={link.name}
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: index * 0.05 }}
                    >
                      <Link
                        to={link.path}
                        onClick={() => setIsOpen(false)}
                        className={`flex items-center gap-3 px-4 py-3 rounded-xl font-medium transition-colors ${
                          isActiveLink(link.path)
                            ? 'bg-brand-100 text-brand-600'
                            : 'text-gray-700 hover:bg-gray-100'
                        }`}
                      >
                        {link.name}
                      </Link>
                    </motion.div>
                  ))}
                </nav>

                {/* Auth Section */}
                <div className="space-y-3 pt-6 border-t border-gray-100">
                  {isAuthenticated &&
                  user &&
                  user.firstName &&
                  user.lastName ? (
                    <>
                      <div className="flex items-center gap-3 p-4 bg-brand-50 rounded-2xl">
                        <div className="w-12 h-12 bg-gradient-to-r from-brand-500 to-red-500 rounded-full flex items-center justify-center text-white text-lg font-bold">
                          {getUserInitials()}
                        </div>
                        <div className="flex-1">
                          <p className="font-semibold text-gray-900">
                            {user.firstName} {user.lastName}
                          </p>
                          <p className="text-sm text-gray-600">{user.email}</p>
                          <p className="text-xs text-brand-600 capitalize mt-0.5">
                            {user.role}
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setIsOpen(false);
                          navigate(dashboardPath);
                        }}
                        className="flex items-center justify-center gap-2 w-full px-4 py-3 border-2 border-gray-200 rounded-xl font-medium text-gray-700 hover:border-brand-500 hover:text-brand-500 transition-colors"
                      >
                        {isVendor || isAdmin || isDriver ? (
                          <Store className="w-4 h-4" />
                        ) : (
                          <User className="w-4 h-4" />
                        )}
                        {isVendor || isAdmin || isDriver ? 'Go to Dashboard' : 'View Profile'}
                      </button>
                      {!isAdmin && !isDriver && (
                        <button
                          onClick={() => {
                            setIsOpen(false);
                            navigate(isVendor ? '/vendor/reservations' : '/reservations');
                          }}
                          className="flex items-center justify-center gap-2 w-full px-4 py-3 border-2 border-gray-200 rounded-xl font-medium text-gray-700 hover:border-brand-500 hover:text-brand-500 transition-colors"
                        >
                          <CalendarDays className="w-4 h-4" />
                          {isVendor ? 'Reservations' : 'My Reservations'}
                        </button>
                      )}
                      {!isVendor && !isAdmin && !isDriver && (
                        <button
                          onClick={() => {
                            setIsOpen(false);
                            navigate('/group');
                          }}
                          className="flex items-center justify-center gap-2 w-full px-4 py-3 border-2 border-gray-200 rounded-xl font-medium text-gray-700 hover:border-brand-500 hover:text-brand-500 transition-colors"
                        >
                          <Users className="w-4 h-4" />
                          Order Together
                        </button>
                      )}
                      {!isVendor && !isAdmin && !isDriver && (
                        <button
                          onClick={() => {
                            setIsOpen(false);
                            navigate('/support');
                          }}
                          className="flex items-center justify-center gap-2 w-full px-4 py-3 border-2 border-gray-200 rounded-xl font-medium text-gray-700 hover:border-brand-500 hover:text-brand-500 transition-colors"
                        >
                          <HelpCircle className="w-4 h-4" />
                          Help & Support
                        </button>
                      )}
                      <Button
                        onClick={() => {
                          setIsOpen(false);
                          handleLogout();
                        }}
                        className="w-full bg-red-500 hover:bg-red-600 text-white py-3 rounded-xl font-medium"
                      >
                        <LogOut className="w-4 h-4 mr-2" />
                        Log out
                      </Button>
                    </>
                  ) : (
                    <>
                      <Link
                        to="/login"
                        onClick={() => setIsOpen(false)}
                        className="flex items-center justify-center gap-2 w-full px-4 py-3 border-2 border-gray-200 rounded-xl font-medium text-gray-700 hover:border-brand-500 hover:text-brand-500 transition-colors"
                      >
                        <User className="w-4 h-4" />
                        Log in
                      </Link>
                      <Button asChild className="w-full bg-gradient-to-r from-brand-500 to-red-500 hover:from-brand-600 hover:to-red-600 text-white py-3 rounded-xl font-medium shadow-lg shadow-brand-500/25">
                        <Link to="/register" onClick={() => setIsOpen(false)}>
                          Create Account
                        </Link>
                      </Button>
                      {!isAuthenticated && (
                        <Link
                          to="/vendor/register"
                          onClick={() => setIsOpen(false)}
                          className="flex items-center justify-center gap-2 w-full px-4 py-3 rounded-xl font-medium text-brand-600 bg-brand-50 hover:bg-brand-100 transition-colors border border-brand-200"
                        >
                          <Store className="w-4 h-4" />
                          Partner with us – Sell on Food Rush
                        </Link>
                      )}
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </motion.nav>
  );
});

export default Navbar;
