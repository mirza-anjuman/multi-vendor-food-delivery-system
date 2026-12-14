import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Users, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface JoinGroupOrderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const JoinGroupOrderDialog: React.FC<JoinGroupOrderDialogProps> = ({
  open,
  onOpenChange,
}) => {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (cleaned.length !== 6) {
      setError("Please enter a valid 6-character invite code.");
      return;
    }
    setError(null);
    onOpenChange(false);
    setCode("");
    navigate(`/group/join/${cleaned}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm rounded-2xl">
        <DialogHeader>
          <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-orange-100 text-orange-600">
            <Users className="h-5 w-5" aria-hidden="true" />
          </div>
          <DialogTitle>Join a Group Order</DialogTitle>
          <DialogDescription>
            Enter the 6-character invite code shared by your host.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="join-group-code">Invite code</Label>
            <Input
              id="join-group-code"
              value={code}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase().slice(0, 6));
                if (error) setError(null);
              }}
              placeholder="e.g. K7M4XP"
              maxLength={6}
              autoComplete="off"
              className="text-center font-mono text-lg font-bold tracking-[0.3em] uppercase h-12"
            />
            {error && (
              <p role="alert" className="text-xs font-medium text-red-600">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="brand" disabled={code.trim().length < 6}>
              Continue
              <ArrowRight className="ml-1.5 h-4 w-4" aria-hidden="true" />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default JoinGroupOrderDialog;
